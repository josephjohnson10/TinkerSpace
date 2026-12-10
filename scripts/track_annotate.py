#!/usr/bin/env python3
"""Local visual tracker and Set-of-Mark keyframe renderer for Hear the Game.

Extracts pan-compensated screen directions, ByteTrack player/keeper trajectories,
tiled (SAHI-style) football ball detections, and Set-of-Mark annotated keyframes
without sending raw video frames until a downstream grounded step is requested.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import torch
from ultralytics import YOLO


REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PERSON_MODEL = REPO_ROOT / ".local-models" / "yolo11n.pt"
DEFAULT_BALL_MODEL = REPO_ROOT / ".local-models" / "yolo-football-ball-detection.pt"


@dataclass
class Detection:
    x1: float
    y1: float
    x2: float
    y2: float
    conf: float
    source: str

    @property
    def cx(self) -> float:
        return 0.5 * (self.x1 + self.x2)

    @property
    def cy(self) -> float:
        return 0.5 * (self.y1 + self.y2)

    @property
    def area(self) -> float:
        return max(0.0, self.x2 - self.x1) * max(0.0, self.y2 - self.y1)


def select_device(requested: str | None) -> str:
    if requested and requested != "auto":
        return requested
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def direction_label(dx_norm: float, threshold: float = 0.03) -> str:
    if dx_norm <= -threshold:
        return "camera-left"
    if dx_norm >= threshold:
        return "camera-right"
    return "stationary"


def green_pitch_ratio(frame_bgr: np.ndarray) -> float:
    """Estimate fraction of field-green hues in mid-to-lower region as a context hint."""
    h, w = frame_bgr.shape[:2]
    roi = frame_bgr[int(h * 0.25) :, :]
    small = cv2.resize(roi, (160, 90), interpolation=cv2.INTER_AREA)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    mask = cv2.inRange(hsv, (28, 30, 30), (96, 255, 255))
    return float(np.mean(mask > 0))


def sample_video(video_path: Path, target_fps: float, max_samples: int) -> dict[str, Any]:
    """Decode evenly spaced frames sequentially for predictable timing across codecs."""
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video: {video_path}")

    native_fps = float(cap.get(cv2.CAP_PROP_FPS) or 25.0)
    if not math.isfinite(native_fps) or native_fps <= 1.0:
        native_fps = 25.0
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)

    est_duration = (total_frames / native_fps) if total_frames > 0 else 10.0
    effective_fps = min(target_fps, max_samples / max(est_duration, 0.5))
    step = max(1, int(round(native_fps / max(effective_fps, 0.5))))

    frames: list[np.ndarray] = []
    times: list[float] = []
    grays: list[np.ndarray] = []

    idx = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if idx % step == 0:
            frames.append(frame)
            times.append(idx / native_fps)
            small_gray = cv2.cvtColor(
                cv2.resize(frame, (320, 180), interpolation=cv2.INTER_AREA),
                cv2.COLOR_BGR2GRAY,
            )
            grays.append(small_gray)
            if len(frames) >= max_samples:
                break
        idx += 1

    cap.release()
    if not frames:
        raise RuntimeError(f"No video frames decoded from: {video_path}")

    actual_duration = max(times[-1], idx / native_fps)
    return {
        "native_fps": native_fps,
        "duration": actual_duration,
        "width": width or frames[0].shape[1],
        "height": height or frames[0].shape[0],
        "frames": frames,
        "times": times,
        "grays": grays,
    }


def compute_iou(a: Detection, b: Detection) -> float:
    ix1 = max(a.x1, b.x1)
    iy1 = max(a.y1, b.y1)
    ix2 = min(a.x2, b.x2)
    iy2 = min(a.y2, b.y2)
    iw = max(0.0, ix2 - ix1)
    ih = max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0.0:
        return 0.0
    union = a.area + b.area - inter
    return inter / max(union, 1e-6)


def nms_detections(dets: list[Detection], iou_thresh: float = 0.35) -> list[Detection]:
    ordered = sorted(dets, key=lambda d: d.conf, reverse=True)
    kept: list[Detection] = []
    for cand in ordered:
        if all(compute_iou(cand, prev) < iou_thresh for prev in kept):
            kept.append(cand)
    return kept


def make_tiles(width: int, height: int, cols: int, rows: int, overlap: float = 0.22) -> list[tuple[int, int, int, int]]:
    tile_w = int(math.ceil(width / (cols - (cols - 1) * overlap)))
    tile_h = int(math.ceil(height / (rows - (rows - 1) * overlap)))
    step_x = max(1, int(round(tile_w * (1.0 - overlap))))
    step_y = max(1, int(round(tile_h * (1.0 - overlap))))

    tiles: list[tuple[int, int, int, int]] = []
    for r in range(rows):
        y1 = min(r * step_y, max(0, height - tile_h))
        y2 = min(height, y1 + tile_h)
        for c in range(cols):
            x1 = min(c * step_x, max(0, width - tile_w))
            x2 = min(width, x1 + tile_w)
            tiles.append((x1, y1, x2, y2))
    return tiles


def estimate_camera_pans(
    grays: list[np.ndarray],
    times: list[float],
    person_boxes_norm: list[list[tuple[float, float, float, float]]],
) -> list[dict[str, float | str]]:
    """Measure global camera pan between samples while masking moving person boxes.

    If background grass shifts left (bg_dx < 0), the camera panned camera-right (pan_dx > 0).
    Adding pan_dx back to a track's screen delta estimates pitch-relative movement.
    """
    n = len(grays)
    gh, gw = grays[0].shape[:2]
    pans: list[dict[str, float | str]] = [
        {"dt": 0.0, "panDxNorm": 0.0, "panDyNorm": 0.0, "panRatePerSec": 0.0, "direction": "steady"}
    ]
    for i in range(1, n):
        dt = max(1e-3, times[i] - times[i - 1])
        mask = np.full((gh, gw), 255, dtype=np.uint8)
        for x1, y1, x2, y2 in person_boxes_norm[i - 1]:
            px1 = max(0, int(x1 * gw) - 3)
            py1 = max(0, int(y1 * gh) - 3)
            px2 = min(gw, int(x2 * gw) + 3)
            py2 = min(gh, int(y2 * gh) + 3)
            mask[py1:py2, px1:px2] = 0

        pts = cv2.goodFeaturesToTrack(grays[i - 1], maxCorners=120, qualityLevel=0.01, minDistance=12, mask=mask)
        pan_dx = 0.0
        pan_dy = 0.0
        if pts is not None and len(pts) >= 6:
            nxt, status, _ = cv2.calcOpticalFlowPyrLK(grays[i - 1], grays[i], pts, None, winSize=(19, 19), maxLevel=3)
            if nxt is not None and status is not None:
                good_prev = pts[status.ravel() == 1]
                good_next = nxt[status.ravel() == 1]
                if len(good_prev) >= 6:
                    delta = (good_next - good_prev).reshape(-1, 2)
                    med_x = float(np.median(delta[:, 0]))
                    med_y = float(np.median(delta[:, 1]))
                    inliers = np.abs(delta[:, 0] - med_x) < 12.0
                    if np.sum(inliers) >= 4:
                        med_x = float(np.median(delta[inliers, 0]))
                        med_y = float(np.median(delta[inliers, 1]))
                    pan_dx = -med_x / gw
                    pan_dy = -med_y / gh

        rate = pan_dx / dt
        if rate <= -0.10:
            pdir = "panning-camera-left"
        elif rate >= 0.10:
            pdir = "panning-camera-right"
        else:
            pdir = "steady"
        pans.append({
            "dt": round(dt, 4),
            "panDxNorm": round(pan_dx, 5),
            "panDyNorm": round(pan_dy, 5),
            "panRatePerSec": round(rate, 4),
            "direction": pdir,
        })
    return pans


def track_people_and_coco(
    person_model_path: Path,
    frames: list[np.ndarray],
    width: int,
    height: int,
    device: str,
) -> tuple[list[dict[int, tuple[float, float, float, float, float]]], list[list[Detection]]]:
    """Run YOLO11 + ByteTrack across sampled frames, boosting imgsz on distant wide clips."""
    probe_model = YOLO(str(person_model_path))
    probe_counts = []
    probe_heights = []
    for fi in range(0, len(frames), max(1, len(frames) // 3))[:3]:
        pres = probe_model.predict(frames[fi], classes=[0], conf=0.22, imgsz=640, device=device, verbose=False)[0]
        if pres.boxes is not None and len(pres.boxes) > 0:
            xyxy = pres.boxes.xyxy.cpu().numpy()
            probe_counts.append(len(xyxy))
            probe_heights.extend(float((b[3] - b[1]) / height) for b in xyxy)
        else:
            probe_counts.append(0)

    median_h = float(np.median(probe_heights)) if probe_heights else 0.0
    tiny_overhead = (max(probe_counts, default=0) < 4) or (0.0 < median_h < 0.085)
    track_imgsz = 1280 if tiny_overhead else 960 if max(width, height) >= 1280 else 640
    track_conf = 0.15 if tiny_overhead else 0.18

    # Re-instantiate fresh tracker state for ByteTrack consistency
    person_model = YOLO(str(person_model_path))
    person_per_frame: list[dict[int, tuple[float, float, float, float, float]]] = []
    coco_balls_per_frame: list[list[Detection]] = []

    for frame in frames:
        res = person_model.track(
            frame,
            persist=True,
            tracker="bytetrack.yaml",
            classes=[0, 32],
            conf=track_conf,
            imgsz=track_imgsz,
            device=device,
            verbose=False,
        )[0]
        p_map: dict[int, tuple[float, float, float, float, float]] = {}
        c_balls: list[Detection] = []

        boxes = res.boxes
        if boxes is not None and len(boxes) > 0:
            xyxy = boxes.xyxy.cpu().numpy()
            confs = boxes.conf.cpu().numpy()
            clss = boxes.cls.cpu().numpy().astype(int)
            ids = boxes.id.cpu().numpy().astype(int) if boxes.id is not None else np.arange(len(xyxy)) + 1000
            for (x1, y1, x2, y2), conf, cls_id, tid in zip(xyxy, confs, clss, ids):
                nx1, ny1, nx2, ny2 = float(x1 / width), float(y1 / height), float(x2 / width), float(y2 / height)
                if cls_id == 0:
                    p_map[int(tid)] = (nx1, ny1, nx2, ny2, float(conf))
                elif cls_id == 32:
                    c_balls.append(Detection(nx1, ny1, nx2, ny2, float(conf), "coco_sports_ball"))
        person_per_frame.append(p_map)
        coco_balls_per_frame.append(c_balls)

    return person_per_frame, coco_balls_per_frame


def local_pitch_green_fraction(frame: np.ndarray, cx_norm: float, cy_norm: float) -> float:
    """Check whether a tight local patch around (cx, cy) contains pitch green."""
    h, w = frame.shape[:2]
    rx, ry = max(8, int(w * 0.022)), max(8, int(h * 0.028))
    cx, cy = int(cx_norm * w), int(cy_norm * h)
    patch = frame[max(0, cy - ry) : min(h, cy + ry), max(0, cx - rx) : min(w, cx + rx)]
    if patch.size == 0:
        return 0.0
    hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
    mask = cv2.inRange(hsv, (28, 25, 25), (96, 255, 255))
    return float(np.mean(mask > 0))


def overlaps_person_extremity(det: Detection, p_map: dict[int, tuple[float, float, float, float, float]]) -> bool:
    """Identify weak detections coinciding with a player's head/cleats (common white-sock FP)."""
    for px1, py1, px2, py2, _ in p_map.values():
        ph = max(1e-4, py2 - py1)
        if (px1 - 0.008) <= det.cx <= (px2 + 0.008):
            in_feet = (py1 + 0.78 * ph) <= det.cy <= (py2 + 0.012)
            in_head = (py1 - 0.01) <= det.cy <= (py1 + 0.22 * ph)
            if in_feet or in_head:
                return True
    return False


def detect_football_balls(
    ball_model: YOLO,
    frames: list[np.ndarray],
    person_per_frame: list[dict[int, tuple[float, float, float, float, float]]],
    coco_balls_per_frame: list[list[Detection]],
    width: int,
    height: int,
    device: str,
    mean_pitch_green: float,
) -> list[list[Detection]]:
    """Detect footballs using full-frame pass plus adaptive batched SAHI tiling."""
    heights = [
        y2 - y1
        for p_map in person_per_frame
        for (_, y1, _, y2, _) in p_map.values()
        if (y2 - y1) < 0.45
    ]
    median_person_h = float(np.median(heights)) if heights else 0.18
    always_tile = median_person_h < 0.16 or max(width, height) >= 1280
    cols, rows = (3, 2) if median_person_h < 0.11 else (2, 2)
    tiles = make_tiles(width, height, cols, rows, overlap=0.22)

    all_candidates: list[list[Detection]] = []
    for idx, frame in enumerate(frames):
        dets: list[Detection] = []
        full_res = ball_model.predict(frame, imgsz=960, conf=0.26, device=device, verbose=False)[0]
        if full_res.boxes is not None and len(full_res.boxes) > 0:
            xyxy = full_res.boxes.xyxy.cpu().numpy()
            confs = full_res.boxes.conf.cpu().numpy()
            for (x1, y1, x2, y2), conf in zip(xyxy, confs):
                dets.append(Detection(float(x1 / width), float(y1 / height), float(x2 / width), float(y2 / height), float(conf), "football_full"))

        best_full = max((d.conf for d in dets), default=0.0)
        if always_tile or best_full < 0.48:
            crops = [frame[ty1:ty2, tx1:tx2] for (tx1, ty1, tx2, ty2) in tiles]
            tile_results = ball_model.predict(crops, imgsz=640, conf=0.28, device=device, verbose=False)
            for (tx1, ty1, _, _), tres in zip(tiles, tile_results):
                if tres.boxes is not None and len(tres.boxes) > 0:
                    xyxy = tres.boxes.xyxy.cpu().numpy()
                    confs = tres.boxes.conf.cpu().numpy()
                    for (x1, y1, x2, y2), conf in zip(xyxy, confs):
                        dets.append(
                            Detection(
                                float((tx1 + x1) / width),
                                float((ty1 + y1) / height),
                                float((tx1 + x2) / width),
                                float((ty1 + y2) / height),
                                float(conf),
                                "football_sahi",
                            )
                        )

        filtered: list[Detection] = []
        p_map = person_per_frame[idx]
        for d in dets:
            bw, bh = d.x2 - d.x1, d.y2 - d.y1
            if bw > 0.12 or bh > 0.16:
                continue
            # Reject extreme top-border stands/lights or left/right border edge artifacts
            if d.cy < 0.08 or d.cy > 0.97 or d.cx < 0.025 or d.cx > 0.975:
                continue
            # Only require surrounding grass near top stands (allow goal-net height y=0.25..0.60)
            if mean_pitch_green >= 0.35 and d.cy < 0.32 and d.conf < 0.58:
                if local_pitch_green_fraction(frame, d.cx, d.cy) < 0.08:
                    continue
            if overlaps_person_extremity(d, p_map) and d.conf < 0.54:
                continue
            filtered.append(d)

        if not filtered:
            for cd in coco_balls_per_frame[idx]:
                if cd.conf >= 0.42 and 0.08 <= cd.cy <= 0.96:
                    filtered.append(cd)

        all_candidates.append(nms_detections(filtered, iou_thresh=0.35))

    return all_candidates


def link_ball_trajectory(
    candidates_per_frame: list[list[Detection]],
    times: list[float],
) -> tuple[list[Detection | None], list[dict[str, Any]]]:
    """Link temporally plausible ball detections into verified trajectory segments."""
    n = len(times)
    selected: list[Detection | None] = [None] * n
    last_idx: int | None = None

    for i in range(n):
        cands = candidates_per_frame[i]
        if not cands:
            continue
        if last_idx is None:
            best = max(cands, key=lambda d: d.conf)
            if best.conf >= 0.30 or any(
                math.hypot(d.cx - best.cx, d.cy - best.cy) < 0.25
                for j in range(i + 1, min(n, i + 4))
                for d in candidates_per_frame[j]
            ):
                selected[i] = best
                last_idx = i
            continue

        dt = max(0.05, times[i] - times[last_idx])
        prev = selected[last_idx]
        assert prev is not None

        if dt <= 0.60:
            max_dist = max(0.06, min(0.24, 1.15 * dt))
            near = []
            for d in cands:
                dist = math.hypot(d.cx - prev.cx, d.cy - prev.cy)
                if dist > max_dist:
                    continue
                # Prevent weak or medium off-spot detections from pulling away from a strong anchor
                if dist > 0.10 and prev.conf >= 0.55 and d.conf < 0.52:
                    continue
                near.append((dist, d))
            if near:
                # Prefer smooth spatial continuation strongly over confidence spikes
                near.sort(key=lambda item: item[0] - 0.08 * item[1].conf)
                selected[i] = near[0][1]
                last_idx = i
                continue
            # Do not fall through on short gaps when a candidate jump was rejected
            if dt < 0.60:
                continue

        # Re-acquire high-confidence track only after a genuine >= 0.6s gap or strong >= 0.62 hit
        best = max(cands, key=lambda d: d.conf)
        has_neighbor = any(
            math.hypot(d.cx - best.cx, d.cy - best.cy) < 0.18
            for j in range(i + 1, min(n, i + 4))
            for d in candidates_per_frame[j]
        )
        if best.conf >= 0.62 or (best.conf >= 0.48 and has_neighbor):
            selected[i] = best
            last_idx = i

    # Drop isolated singleton points with no nearby supporting sample within 0.9s
    for i in range(n):
        cur = selected[i]
        if cur is None:
            continue
        supported = any(
            j != i
            and selected[j] is not None
            and abs(times[j] - times[i]) <= 0.9
            and math.hypot(selected[j].cx - cur.cx, selected[j].cy - cur.cy) <= 0.45
            for j in range(max(0, i - 4), min(n, i + 5))
        )
        if not supported and cur.conf < 0.65:
            selected[i] = None

    # Build contiguous segments (no jumping > 0.24 screen widths across a > 0.5s gap)
    raw_segments: list[list[int]] = []
    cur_seg: list[int] = []
    for i, det in enumerate(selected):
        if det is None:
            continue
        if not cur_seg:
            cur_seg = [i]
            continue
        p = cur_seg[-1]
        prev_det = selected[p]
        assert prev_det is not None
        gap = times[i] - times[p]
        step_dist = math.hypot(det.cx - prev_det.cx, det.cy - prev_det.cy)
        if gap <= 0.55 and step_dist <= 0.26:
            cur_seg.append(i)
        else:
            raw_segments.append(cur_seg)
            cur_seg = [i]
    if cur_seg:
        raw_segments.append(cur_seg)

    segments: list[dict[str, Any]] = []
    for seg in raw_segments:
        if len(seg) < 2:
            continue
        i0, i1 = seg[0], seg[-1]
        d0, d1 = selected[i0], selected[i1]
        assert d0 is not None and d1 is not None
        dx = d1.cx - d0.cx
        confs = [selected[k].conf for k in seg if selected[k] is not None]
        mean_conf = float(np.mean(confs))
        # Measure path smoothness to reject erratic noise jumps masquerading as ball motion
        step_total = sum(
            math.hypot(selected[b].cx - selected[a].cx, selected[b].cy - selected[a].cy)
            for a, b in zip(seg, seg[1:])
        )
        net_disp = math.hypot(d1.cx - d0.cx, d1.cy - d0.cy)
        if net_disp >= 0.08 and step_total > 2.2 * net_disp and mean_conf < 0.62:
            continue
        sources = sorted({selected[k].source for k in seg if selected[k] is not None})
        segments.append({
            "startSec": round(times[i0], 2),
            "endSec": round(times[i1], 2),
            "points": len(seg),
            "startX": round(d0.cx, 3),
            "startY": round(d0.cy, 3),
            "endX": round(d1.cx, 3),
            "endY": round(d1.cy, 3),
            "dxNorm": round(dx, 3),
            "screenDirection": direction_label(dx, threshold=0.03),
            "meanConf": round(mean_conf, 3),
            "sources": sources,
        })

    return selected, segments


def summarize_person_tracks(
    person_per_frame: list[dict[int, tuple[float, float, float, float, float]]],
    times: list[float],
    pans: list[dict[str, float | str]],
    frames: list[np.ndarray],
) -> tuple[dict[int, str], list[dict[str, Any]], int]:
    """Map raw ByteTrack IDs to readable P1..Pk tags, excluding foreground crowd."""
    track_points: dict[int, list[tuple[int, float, float, float, float, float]]] = {}
    for fi, p_map in enumerate(person_per_frame):
        for tid, (x1, y1, x2, y2, conf) in p_map.items():
            cx = 0.5 * (x1 + x2)
            cy = 0.5 * (y1 + y2)
            area = max(0.0, x2 - x1) * max(0.0, y2 - y1)
            track_points.setdefault(tid, []).append((fi, cx, cy, area, y2, conf))

    cum_pan_x = [0.0] * len(times)
    for i in range(1, len(times)):
        cum_pan_x[i] = cum_pan_x[i - 1] + float(pans[i]["panDxNorm"])

    # Compute typical on-pitch player box area so oversized foreground spectators stand out
    mid_areas = [
        float(np.mean([p[3] for p in pts]))
        for pts in track_points.values()
        if len(pts) >= 2 and 0.15 < float(np.mean([p[2] for p in pts])) < 0.72
    ]
    median_field_area = float(np.median(mid_areas)) if mid_areas else 0.015

    ranked: list[tuple[float, int, dict[str, Any]]] = []
    crowd_count = 0
    for tid, pts in track_points.items():
        if len(pts) < 2:
            continue
        i0, x0, y0, _, _, _ = pts[0]
        i1, x1, y1, _, _, _ = pts[-1]
        mean_area = float(np.mean([p[3] for p in pts]))
        mean_x = float(np.mean([p[1] for p in pts]))
        mean_y = float(np.mean([p[2] for p in pts]))
        max_y2 = max(p[4] for p in pts)
        xs = [p[1] for p in pts]
        ys = [p[2] for p in pts]
        screen_dx = x1 - x0
        pitch_dx = screen_dx + (cum_pan_x[i1] - cum_pan_x[i0])
        travel_span = (max(xs) - min(xs)) + (max(ys) - min(ys))

        # Check local green turf near feet on representative frame
        mid_pt = pts[len(pts) // 2]
        feet_green = local_pitch_green_fraction(frames[mid_pt[0]], mid_pt[1], min(0.98, mid_pt[4]))
        oversized_edge = mean_area > max(0.04, median_field_area * 3.0) and (max_y2 > 0.85 or mean_y > 0.68)
        off_pitch_bottom_crowd = max_y2 >= 0.985 or (mean_y >= 0.68 and feet_green < 0.12)
        off_pitch_stands = mean_y < 0.30 and feet_green < 0.08
        foreground_occluder = bool(oversized_edge or off_pitch_bottom_crowd or off_pitch_stands)
        if foreground_occluder:
            crowd_count += 1
            continue

        score = travel_span * 2.2 + min(1.0, len(pts) / max(len(times), 1))
        ranked.append((
            score,
            tid,
            {
                "rawId": tid,
                "samples": len(pts),
                "startSec": round(times[i0], 2),
                "endSec": round(times[i1], 2),
                "startX": round(x0, 3),
                "startY": round(y0, 3),
                "endX": round(x1, 3),
                "endY": round(y1, 3),
                "dxNorm": round(screen_dx, 3),
                "pitchDxNorm": round(pitch_dx, 3),
                "screenDirection": direction_label(screen_dx, threshold=0.03),
                "pitchDirection": direction_label(pitch_dx, threshold=0.03),
                "meanX": round(mean_x, 3),
                "meanY": round(mean_y, 3),
                "meanBoxAreaPct": round(mean_area * 100.0, 2),
                "likelyForegroundSpectator": False,
            },
        ))

    ranked.sort(key=lambda item: item[0], reverse=True)
    id_to_label: dict[int, str] = {}
    top_tracks: list[dict[str, Any]] = []
    for idx, (_, tid, summary) in enumerate(ranked[:22], start=1):
        label = f"P{idx}"
        id_to_label[tid] = label
        top_tracks.append({"tag": label, **summary})

    return id_to_label, top_tracks, crowd_count


def select_keyframe_indices(
    frames: list[np.ndarray],
    times: list[float],
    ball_track: list[Detection | None],
    person_per_frame: list[dict[int, tuple[float, float, float, float, float]]],
    pans: list[dict[str, float | str]],
    max_keyframes: int = 8,
) -> list[int]:
    """Select diverse high-signal keyframes covering start, peaks, and end."""
    n = len(frames)
    if n <= max_keyframes:
        return list(range(n))

    scores = np.zeros(n, dtype=float)
    for i in range(1, n):
        dt = max(1e-3, times[i] - times[i - 1])
        scores[i] += min(0.5, abs(float(pans[i]["panRatePerSec"])))
        if ball_track[i] is not None:
            scores[i] += 0.35 * ball_track[i].conf
            if ball_track[i - 1] is not None:
                speed = math.hypot(ball_track[i].cx - ball_track[i - 1].cx, ball_track[i].cy - ball_track[i - 1].cy) / dt
                scores[i] += min(1.5, speed)
        # Active person motion dispersion
        p_disp = []
        for tid, b in person_per_frame[i].items():
            if tid in person_per_frame[i - 1]:
                pb = person_per_frame[i - 1][tid]
                p_disp.append(abs((b[0] + b[2]) * 0.5 - (pb[0] + pb[2]) * 0.5) / dt)
        if p_disp:
            scores[i] += min(1.0, float(np.percentile(p_disp, 90)))

    chosen = {0, n - 1}
    # Anchor uniformly first so full clip timeline is covered
    anchor_count = min(4, max_keyframes - 2)
    for k in range(1, anchor_count + 1):
        chosen.add(int(round(k * (n - 1) / (anchor_count + 1))))

    # Add highest action-energy peaks well separated from already chosen frames
    min_gap = max(1, int(round(n / (max_keyframes * 1.4))))
    for idx in np.argsort(-scores):
        if len(chosen) >= max_keyframes:
            break
        if all(abs(int(idx) - c) >= min_gap for c in chosen):
            chosen.add(int(idx))

    return sorted(chosen)


def render_som_frame(
    frame: np.ndarray,
    frame_idx: int,
    timestamp: float,
    pan_info: dict[str, float | str],
    person_boxes: dict[int, tuple[float, float, float, float, float]],
    prev_person_boxes: dict[int, tuple[float, float, float, float, float]],
    id_to_label: dict[int, str],
    ball_trail: list[Detection | None],
) -> np.ndarray:
    """Draw explicit LEFT/RIGHT headers, numbered player tags, and ball trail arrows."""
    h, w = frame.shape[:2]
    scale = min(1.0, 960.0 / max(w, 1))
    out = cv2.resize(frame, (int(round(w * scale)), int(round(h * scale))), interpolation=cv2.INTER_AREA)
    oh, ow = out.shape[:2]

    # Top banner strip with clear orientation anchors so VLM never flips left/right
    bar_h = 36
    cv2.rectangle(out, (0, 0), (ow, bar_h), (16, 20, 26), -1)
    cv2.putText(out, "< CAMERA-LEFT", (12, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (120, 240, 255), 2, cv2.LINE_AA)
    pan_txt = str(pan_info["direction"]).replace("panning-", "pan:")
    mid_txt = f"t={timestamp:.2f}s | {pan_txt}"
    text_sz, _ = cv2.getTextSize(mid_txt, cv2.FONT_HERSHEY_SIMPLEX, 0.58, 2)
    cv2.putText(out, mid_txt, (max(180, (ow - text_sz[0]) // 2), 24), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (245, 245, 245), 2, cv2.LINE_AA)
    right_txt = "CAMERA-RIGHT >"
    rsz, _ = cv2.getTextSize(right_txt, cv2.FONT_HERSHEY_SIMPLEX, 0.62, 2)
    cv2.putText(out, right_txt, (max(12, ow - rsz[0] - 12), 24), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (255, 210, 110), 2, cv2.LINE_AA)

    # Draw numbered people (cyan boxes so they stay visually distinct from yellow/orange ball overlays)
    for tid, (nx1, ny1, nx2, ny2, _) in person_boxes.items():
        tag = id_to_label.get(tid)
        if not tag:
            continue
        x1, y1 = int(round(nx1 * ow)), max(bar_h, int(round(ny1 * oh)))
        x2, y2 = int(round(nx2 * ow)), int(round(ny2 * oh))
        cv2.rectangle(out, (x1, y1), (x2, y2), (255, 220, 0), 2)
        cv2.rectangle(out, (x1, max(bar_h, y1 - 18)), (min(ow, x1 + 38), y1), (255, 220, 0), -1)
        cv2.putText(out, tag, (x1 + 3, max(bar_h + 13, y1 - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (10, 15, 20), 1, cv2.LINE_AA)

        if tid in prev_person_boxes:
            px1, py1, px2, py2, _ = prev_person_boxes[tid]
            pcx = int(round(0.5 * (px1 + px2) * ow))
            pcy = int(round(0.5 * (py1 + py2) * oh))
            ccx = int(round(0.5 * (nx1 + nx2) * ow))
            ccy = int(round(0.5 * (ny1 + ny2) * oh))
            if math.hypot(ccx - pcx, ccy - pcy) >= 6:
                cv2.arrowedLine(out, (pcx, pcy), (ccx, ccy), (0, 255, 140), 2, tipLength=0.35)

    # Draw trailing ball positions and bright highlight around current ball
    trail_pts = [(int(round(d.cx * ow)), int(round(d.cy * oh)), d) for d in ball_trail if d is not None]
    for a, b in zip(trail_pts, trail_pts[1:]):
        cv2.line(out, (a[0], a[1]), (b[0], b[1]), (0, 165, 255), 3, cv2.LINE_AA)
    if len(trail_pts) >= 2:
        cv2.arrowedLine(out, (trail_pts[-2][0], trail_pts[-2][1]), (trail_pts[-1][0], trail_pts[-1][1]), (0, 140, 255), 3, tipLength=0.45)

    cur_ball = ball_trail[-1] if ball_trail else None
    if cur_ball is not None:
        bx, by = int(round(cur_ball.cx * ow)), int(round(cur_ball.cy * oh))
        cv2.circle(out, (bx, by), 15, (0, 255, 255), 3, cv2.LINE_AA)
        label = f"BALL {cur_ball.conf:.2f}"
        ty = max(bar_h + 16, by - 18)
        cv2.rectangle(out, (max(0, bx - 30), ty - 15), (min(ow, bx + 52), ty + 3), (0, 255, 255), -1)
        cv2.putText(out, label, (max(2, bx - 28), ty - 2), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (10, 15, 20), 1, cv2.LINE_AA)

    return out


def analyze_video(
    video_path: Path,
    out_dir: Path,
    *,
    person_model_path: Path = DEFAULT_PERSON_MODEL,
    ball_model_path: Path = DEFAULT_BALL_MODEL,
    fps: float = 5.0,
    max_samples: int = 110,
    max_keyframes: int = 8,
    device: str = "auto",
) -> dict[str, Any]:
    t0 = time.monotonic()
    dev = select_device(device)
    out_dir.mkdir(parents=True, exist_ok=True)
    kf_dir = out_dir / "keyframes"
    kf_dir.mkdir(parents=True, exist_ok=True)

    decoded = sample_video(video_path, target_fps=fps, max_samples=max_samples)
    frames = decoded["frames"]
    times = decoded["times"]
    width = decoded["width"]
    height = decoded["height"]

    pitch_ratios = [green_pitch_ratio(frames[i]) for i in range(0, len(frames), max(1, len(frames) // 5))]
    mean_pitch_green = round(float(np.mean(pitch_ratios)), 3)

    ball_model = YOLO(str(ball_model_path))

    person_per_frame, coco_balls_per_frame = track_people_and_coco(person_model_path, frames, width, height, dev)
    norm_boxes_list = [[(x1, y1, x2, y2) for (x1, y1, x2, y2, _) in p.values()] for p in person_per_frame]
    pans = estimate_camera_pans(decoded["grays"], times, norm_boxes_list)

    ball_candidates = detect_football_balls(
        ball_model, frames, person_per_frame, coco_balls_per_frame, width, height, dev, mean_pitch_green
    )
    ball_track, ball_segments = link_ball_trajectory(ball_candidates, times)
    id_to_label, top_tracks, crowd_count = summarize_person_tracks(person_per_frame, times, pans, frames)

    # Identify significant pan intervals (suppress small jitter below 0.08 screen widths)
    pan_events: list[dict[str, Any]] = []
    cur_pan: dict[str, Any] | None = None
    for i, pan in enumerate(pans):
        pdir = str(pan["direction"])
        if pdir != "steady":
            if cur_pan and cur_pan["direction"] == pdir:
                cur_pan["endSec"] = round(times[i], 2)
                cur_pan["totalPanDxNorm"] = round(cur_pan["totalPanDxNorm"] + float(pan["panDxNorm"]), 3)
            else:
                if cur_pan and abs(cur_pan["totalPanDxNorm"]) >= 0.08:
                    pan_events.append(cur_pan)
                cur_pan = {
                    "startSec": round(times[max(0, i - 1)], 2),
                    "endSec": round(times[i], 2),
                    "direction": pdir,
                    "totalPanDxNorm": round(float(pan["panDxNorm"]), 3),
                }
        elif cur_pan:
            if abs(cur_pan["totalPanDxNorm"]) >= 0.08:
                pan_events.append(cur_pan)
            cur_pan = None
    if cur_pan and abs(cur_pan["totalPanDxNorm"]) >= 0.08:
        pan_events.append(cur_pan)

    kf_indices = select_keyframe_indices(frames, times, ball_track, person_per_frame, pans, max_keyframes=max_keyframes)
    keyframes_meta: list[dict[str, Any]] = []
    for k_idx, fi in enumerate(kf_indices, start=1):
        lookback_fi = max(0, fi - 2)
        trail = ball_track[max(0, fi - 3) : fi + 1]
        annotated = render_som_frame(
            frames[fi],
            fi,
            times[fi],
            pans[fi],
            person_per_frame[fi],
            person_per_frame[lookback_fi],
            id_to_label,
            trail,
        )
        out_jpg = kf_dir / f"kf-{k_idx:02d}.jpg"
        cv2.imwrite(str(out_jpg), annotated, [int(cv2.IMWRITE_JPEG_QUALITY), 76])

        visible_tags = sorted(
            {
                id_to_label[tid]
                for tid in person_per_frame[fi]
                if tid in id_to_label
            },
            key=lambda s: int(s[1:]),
        )
        b = ball_track[fi]
        keyframes_meta.append({
            "index": k_idx,
            "file": f"keyframes/kf-{k_idx:02d}.jpg",
            "timeSec": round(times[fi], 2),
            "panDirection": pans[fi]["direction"],
            "visiblePersonTags": visible_tags,
            "ball": None if b is None else {
                "xNorm": round(b.cx, 3),
                "yNorm": round(b.cy, 3),
                "conf": round(b.conf, 3),
                "source": b.source,
            },
        })

    ball_detected_frames = sum(1 for b in ball_track if b is not None)
    result = {
        "durationSeconds": round(decoded["duration"], 3),
        "width": width,
        "height": height,
        "sampledFrames": len(frames),
        "device": dev,
        "elapsedMs": int(round((time.monotonic() - t0) * 1000)),
        "pitchGreenRatio": mean_pitch_green,
        "ballDetectionRate": round(ball_detected_frames / max(len(frames), 1), 3),
        "excludedOffPitchPeopleCount": crowd_count,
        "ballSegments": ball_segments,
        "cameraPanIntervals": pan_events,
        "trackedPeople": top_tracks,
        "keyframes": keyframes_meta,
    }
    (out_dir / "tracks.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Track players/ball and render Set-of-Mark keyframes.")
    parser.add_argument("video", type=Path, help="Path to local video file.")
    parser.add_argument("--out-dir", type=Path, required=True, help="Output directory for tracks.json and keyframes/.")
    parser.add_argument("--fps", type=float, default=5.0, help="Sampling FPS (default: 5.0).")
    parser.add_argument("--max-samples", type=int, default=110, help="Max decoded samples per clip.")
    parser.add_argument("--max-keyframes", type=int, default=8, help="Max Set-of-Mark keyframes to save.")
    parser.add_argument("--device", type=str, default="auto", help="auto | mps | cpu")
    args = parser.parse_args()

    res = analyze_video(
        args.video.resolve(),
        args.out_dir.resolve(),
        fps=args.fps,
        max_samples=args.max_samples,
        max_keyframes=args.max_keyframes,
        device=args.device,
    )
    print(json.dumps({
        "elapsedMs": res["elapsedMs"],
        "device": res["device"],
        "sampledFrames": res["sampledFrames"],
        "pitchGreenRatio": res["pitchGreenRatio"],
        "ballDetectionRate": res["ballDetectionRate"],
        "ballSegments": res["ballSegments"],
        "cameraPanIntervals": res["cameraPanIntervals"],
        "topPeopleCount": len(res["trackedPeople"]),
        "keyframes": len(res["keyframes"]),
    }, indent=2))


if __name__ == "__main__":
    main()
