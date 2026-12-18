from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import time
import webbrowser
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler
from pathlib import Path, PurePosixPath
from threading import BoundedSemaphore, Lock, RLock, Thread, Timer
from urllib.parse import parse_qs, quote, urlparse
from urllib.request import Request, urlopen

from obs_export import ObsExportManager
from offline_export_bridge import relay as offline_export_relay, progress_taskbar_attention, import_task_resource, viewer_path
from workshop_server import (
    SERVICE_ID, WorkshopHTTPServer, probe_existing_viewer,
    separate_slow_requests, workspace_id,
)


HOST = "127.0.0.1"
PORT = int(os.environ.get("SSV_PORT", "8000"))
if not 1 <= PORT <= 65535:
    raise ValueError("SSV_PORT must be between 1 and 65535")
PROJECT_ROOT = Path(__file__).resolve().parent
ASSET_ROOT = PROJECT_ROOT / "assets"
EXPORT_ROOT = PROJECT_ROOT / "exports"
TRANSLATION_ROOT = PROJECT_ROOT / "translations"
VIDEO_EXPORT_ROOT = EXPORT_ROOT / "video"
VIDEO_EXPORT_WORK_ROOT = VIDEO_EXPORT_ROOT / ".work"
# The real-time renderer is intentionally frozen. Keep the implementation in
# tree for later development, but never start a new recording from a released
# local workshop until background timing/audio are proven stable again.
VIDEO_EXPORT_ENABLED = False
SPEAKER_ROOT = PROJECT_ROOT / "speaker"
SPEAKER_CSV = SPEAKER_ROOT / "speaker.csv"
# LOCAL_MONITOR_BEGIN
MONITOR_ROOT = PROJECT_ROOT / "monitor"
MONITOR_STATE = MONITOR_ROOT / "game-update-state.json"
# LOCAL_MONITOR_END
LEGACY_SPEAKER_CSV = Path(r"D:\ShinyColorsDB-EventViewer-main\speaker\speaker.csv")
BASE_URL = f"http://{HOST}:{PORT}"
APP_URL = f"{BASE_URL}/app.html"
MAX_BODY_SIZE = 128 * 1024 * 1024
MAX_EXTERNAL_CARD_SIZE = 32 * 1024 * 1024
MAX_EXTERNAL_MOVIE_SIZE = 192 * 1024 * 1024
COMMUNITY_CARD_ROOT = "https://cf-static.shinycolors.moe"
DATASITE_API_ROOT = "https://api.shinycolors.moe"
STORY_PATH_URL = "https://raw.githubusercontent.com/biuuu/ShinyColors/gh-pages/story-path.json"
SC_VIEWER_NAME_URL = "https://service.sc-viewer.top/name"
REMOTE_SCENARIO_ROOTS = (
    "https://service.sc-viewer.top/custom/json",
    "https://service.sc-viewer.top/convert/cache/json",
)
METADATA_ROOT = PROJECT_ROOT / "metadata"
SCENARIO_METADATA_CACHE = METADATA_ROOT / "scenario-titles.json"
LIBRARY_GROUP_METADATA_CACHE = METADATA_ROOT / "scenario-library-groups.json"
CARD_IDENTITY_CACHE = METADATA_ROOT / "card-identities.json"
SAFE_KEY = re.compile(r"^[A-Za-z0-9_-]+$")
ALLOWED_ASSET_ROOTS = {"images", "json", "movies", "particles", "sounds", "spine"}
# LOCAL_MONITOR_BEGIN
MAX_MONITOR_ENTRIES = 20000
MAX_CATALOG_CARDS = 24
MAX_CATALOG_EVENTS_PER_CARD = 32
MONITOR_STATE_VERSION = 7
# The original 0.4 listener established its first baseline after the 2026-08-07
# preload had already landed, so those rows could not be distinguished from the
# older archive.  These ids are the one known baseline gap confirmed against
# that update.  Future updates are detected from the official scenario diff and
# do not need a dated recovery list.
MONITOR_V3_RECOVERY_UPDATES = {
    "2026-08-07T06:00:00+00:00": (
        ("produce_events", "201002001"),
        ("produce_events", "201002002"),
        ("produce_events", "201002003"),
        ("produce_events", "201002004"),
        ("produce_events", "201002011"),
        ("produce_events", "300402701"),
        ("produce_events", "300402702"),
        ("produce_events", "300502501"),
        ("produce_events", "300502502"),
        ("produce_events", "301302801"),
        ("produce_events", "301602701"),
        ("produce_events", "301602702"),
        ("special_communications", "4902008013"),
    ),
}
# LOCAL_MONITOR_END

CHARACTER_ARCHIVE_INFO = {
    "001": ("真乃", "星组组活", ("櫻木真乃", "樱木真乃", "真乃")),
    "002": ("灯织", "星组组活", ("風野灯織", "风野灯织", "灯織", "灯织")),
    "003": ("巡", "星组组活", ("八宮めぐる", "八宫巡", "めぐる", "巡")),
    "004": ("恋钟", "安提卡组活", ("月岡恋鐘", "月冈恋钟", "恋鐘", "恋钟")),
    "005": ("摩美美", "安提卡组活", ("田中摩美々", "田中摩美美", "摩美々", "摩美美")),
    "006": ("咲耶", "安提卡组活", ("白瀬咲耶", "白濑咲耶", "咲耶")),
    "007": ("结华", "安提卡组活", ("三峰結華", "三峰结华", "結華", "结华")),
    "008": ("雾子", "安提卡组活", ("幽谷霧子", "幽谷雾子", "霧子", "雾子")),
    "009": ("果穗", "放课后组活", ("小宮果穂", "小宫果穗", "果穂", "果穗", "カホ")),
    "010": ("智代子", "放课后组活", ("園田智代子", "园田智代子", "智代子", "チヨコ")),
    "011": ("树里", "放课后组活", ("西城樹里", "西城树里", "樹里", "树里", "ジュリ")),
    "012": ("凛世", "放课后组活", ("杜野凛世", "凛世", "リンゼ")),
    "013": ("夏叶", "放课后组活", ("有栖川夏葉", "有栖川夏叶", "夏葉", "夏叶", "ナツハ")),
    "014": ("甘奈", "花组组活", ("大崎甘奈", "甘奈")),
    "015": ("甜花", "花组组活", ("大崎甜花", "甜花")),
    "016": ("千雪", "花组组活", ("桑山千雪", "千雪")),
    "017": ("朝日", "迷光组活", ("芹沢あさひ", "芹泽朝日", "あさひ", "朝日")),
    "018": ("冬优子", "迷光组活", ("黛冬優子", "黛冬优子", "冬優子", "冬优子")),
    "019": ("爱依", "迷光组活", ("和泉愛依", "和泉爱依", "愛依", "爱依")),
    "020": ("透", "水组组活", ("浅倉透", "浅仓透", "透")),
    "021": ("圆香", "水组组活", ("樋口円香", "樋口圆香", "円香", "圆香")),
    "022": ("小糸", "水组组活", ("福丸小糸", "小糸")),
    "023": ("雏菜", "水组组活", ("市川雛菜", "市川雏菜", "雛菜", "雏菜")),
    "024": ("日花", "嘘组组活", ("七草にちか", "七草日花", "にちか", "日花")),
    "025": ("美琴", "嘘组组活", ("緋田美琴", "绯田美琴", "美琴")),
    "026": ("路加", "黑星组活", ("斑鳩ルカ", "斑鸠路加", "ルカ", "路加")),
    "027": ("羽那", "黑星组活", ("鈴木羽那", "铃木羽那", "羽那")),
    "028": ("阳希", "黑星组活", ("郁田はるき", "郁田阳希", "はるき", "阳希")),
    "091": ("叶月", "283Pro剧情", ("七草はづき", "七草叶月", "はづき", "叶月")),
    "801": ("露比", "B小町联动", ("ルビー", "露比")),
    "802": ("加奈", "B小町联动", ("有馬かな", "有马加奈", "かな", "加奈")),
    "803": ("MEM啾", "B小町联动", ("MEMちょ", "MEM啾")),
    "804": ("茜音", "剧团Lalalai联动", ("黒川あかね", "黑川茜", "あかね", "茜音")),
}

UNIT_PRODUCE_ARCHIVE_LABELS = {
    "0001": "星组",
    "0002": "安提卡",
    "0003": "放课后",
    "0004": "花组",
    "0005": "迷光",
    "0006": "水组",
    "0007": "嘘组",
    "0008": "黑星",
}

LIBRARY_UNIT_LABEL_REPLACEMENTS = {
    "ALSTROEMERIA组活": "花组组活",
    "noctchill组活": "水组组活",
    "SHHis组活": "嘘组组活",
    "CoMETIK组活": "黑星组活",
}


VIDEO_EXPORT_JOBS: dict[str, dict[str, object]] = {}
VIDEO_EXPORT_LOCK = Lock()
SCENARIO_METADATA_LOCK = Lock()
SPEAKER_LOCK = RLock()
FILE_WRITE_LOCKS = tuple(Lock() for _ in range(64))
EXTERNAL_REQUEST_SLOTS = BoundedSemaphore(6)
LIBRARY_REBUILD_LOCK = Lock()
LIBRARY_METADATA_LOCK = Lock()
MONITOR_STATE_LOCK = Lock()
MONITOR_ENRICHMENT_LOCK = Lock()
MONITOR_ENRICHMENT_RUNNING = False
STORY_PATH_INDEX: dict[str, str] | None = None
SCENARIO_GROUP_SUMMARY_CACHE: dict[str, dict[str, str]] = {}


def find_ffmpeg() -> Path | None:
    candidates = [
        os.environ.get("SSV_FFMPEG", ""),
        str(PROJECT_ROOT / "tools" / "ffmpeg.exe"),
        shutil.which("ffmpeg") or "",
        r"C:\Program Files\iFlyDown\resources\app.asar.unpacked\bin\ffmpeg.exe",
        r"C:\Program Files (x86)\Lenovo\LegionZone\2.0.16.4221\SESDK\plugins\SEGameHLController\Recorder\ffmpeg.exe",
    ]
    for value in candidates:
        if not value:
            continue
        path = Path(value).expanduser()
        if path.is_file():
            return path
    return None


OBS_EXPORT_MANAGER = ObsExportManager(
    project_root=PROJECT_ROOT,
    output_root=VIDEO_EXPORT_ROOT,
    base_url=BASE_URL,
    find_ffmpeg=find_ffmpeg,
)


def public_video_export_job(job: dict[str, object]) -> dict[str, object]:
    return {
        key: job.get(key)
        for key in (
            "jobId", "eventType", "eventId", "state", "stage", "progress",
            "uploadedBytes", "createdAt", "updatedAt", "durationMs", "outputUrl",
            "prerollMs", "outputPath", "error", "ffmpeg",
        )
        if job.get(key) not in (None, "")
    }


def get_video_export_job(job_id: object) -> dict[str, object]:
    key = validate_key(job_id, "video export job")
    with VIDEO_EXPORT_LOCK:
        job = VIDEO_EXPORT_JOBS.get(key)
        if not job:
            raise ValueError("Unknown video export job")
        return job


def create_video_export_job(payload: dict[str, object]) -> dict[str, object]:
    if not VIDEO_EXPORT_ENABLED:
        raise ValueError("视频直出功能已暂停研发；普通播放、纠错和 CSV 合成功能不受影响。")
    event_type = validate_key(payload.get("eventType"), "eventType")
    event_id = validate_key(payload.get("eventId"), "eventId")
    ffmpeg = find_ffmpeg()
    if ffmpeg is None:
        raise ValueError(
            "找不到 FFmpeg。请把 ffmpeg.exe 放进播放器 tools 文件夹，"
            "或通过 SSV_FFMPEG 指定它的位置。"
        )

    job_id = secrets.token_hex(12)
    now = utc_now()
    VIDEO_EXPORT_WORK_ROOT.mkdir(parents=True, exist_ok=True)
    output_dir = VIDEO_EXPORT_ROOT / event_type
    output_dir.mkdir(parents=True, exist_ok=True)
    job: dict[str, object] = {
        "jobId": job_id,
        "eventType": event_type,
        "eventId": event_id,
        "state": "receiving",
        "stage": "等待播放器开始录制",
        "progress": 0,
        "uploadedBytes": 0,
        "nextChunk": 0,
        "createdAt": now,
        "updatedAt": now,
        "inputPath": str(VIDEO_EXPORT_WORK_ROOT / f"{job_id}.webm"),
        "outputPathRaw": str(output_dir / f"{event_id}.mp4"),
        "tempOutputPath": str(VIDEO_EXPORT_WORK_ROOT / f"{job_id}.mp4"),
        "ffmpeg": str(ffmpeg),
    }
    Path(str(job["inputPath"])).write_bytes(b"")
    with VIDEO_EXPORT_LOCK:
        VIDEO_EXPORT_JOBS[job_id] = job
    return public_video_export_job(job)


def append_video_export_chunk(job_id: object, index: int, content: bytes) -> dict[str, object]:
    if not content:
        raise ValueError("Video export chunk is empty")
    job = get_video_export_job(job_id)
    with VIDEO_EXPORT_LOCK:
        if job.get("state") != "receiving":
            raise ValueError("Video export job is no longer receiving data")
        expected = int(job.get("nextChunk") or 0)
        if index != expected:
            raise ValueError(f"Unexpected video export chunk {index}; expected {expected}")
        with Path(str(job["inputPath"])).open("ab") as stream:
            stream.write(content)
        job["nextChunk"] = expected + 1
        job["uploadedBytes"] = int(job.get("uploadedBytes") or 0) + len(content)
        job["stage"] = "正在接收实时渲染画面与声音"
        job["updatedAt"] = utc_now()
        return public_video_export_job(job)


def finish_video_export_job(payload: dict[str, object]) -> dict[str, object]:
    job = get_video_export_job(payload.get("jobId"))
    duration_ms = max(0, int(float(payload.get("durationMs") or 0)))
    preroll_ms = max(0, min(5000, int(float(payload.get("prerollMs") or 0))))
    if duration_ms > 0:
        preroll_ms = min(preroll_ms, max(0, duration_ms - 1))
    with VIDEO_EXPORT_LOCK:
        if job.get("state") != "receiving":
            raise ValueError("Video export job cannot be finalized in its current state")
        if int(job.get("uploadedBytes") or 0) <= 0:
            raise ValueError("Video export did not receive any media data")
        job["state"] = "transcoding"
        job["stage"] = "正在封装 1080p60 MP4"
        job["progress"] = 0
        job["durationMs"] = duration_ms
        job["prerollMs"] = preroll_ms
        job["mimeType"] = str(payload.get("mimeType") or "")[:200]
        job["updatedAt"] = utc_now()
        result = public_video_export_job(job)
    Thread(target=transcode_video_export_job, args=(str(job["jobId"]),), daemon=True).start()
    return result


def cancel_video_export_job(payload: dict[str, object]) -> dict[str, object]:
    job = get_video_export_job(payload.get("jobId"))
    with VIDEO_EXPORT_LOCK:
        if job.get("state") == "transcoding":
            raise ValueError("MP4 is already being encoded and cannot be cancelled from the player")
        job["state"] = "error"
        job["stage"] = "导出已停止"
        job["error"] = str(payload.get("error") or "播放器停止了视频导出")[:1000]
        job["updatedAt"] = utc_now()
        input_path = Path(str(job.get("inputPath") or ""))
        if input_path.is_file():
            input_path.unlink()
        return public_video_export_job(job)


def transcode_video_export_job(job_id: str) -> None:
    with VIDEO_EXPORT_LOCK:
        job = VIDEO_EXPORT_JOBS.get(job_id)
        if not job:
            return
        snapshot = dict(job)

    input_path = Path(str(snapshot["inputPath"]))
    temp_output = Path(str(snapshot["tempOutputPath"]))
    output_path = Path(str(snapshot["outputPathRaw"]))
    preroll_seconds = max(0.0, float(snapshot.get("prerollMs") or 0) / 1000)
    duration_seconds = max(
        0.001,
        (int(snapshot.get("durationMs") or 0) - int(snapshot.get("prerollMs") or 0)) / 1000,
    )
    video_filter = (
        f"trim=start={preroll_seconds:.6f},setpts=PTS-STARTPTS,"
        "scale=1920:1080:flags=lanczos,setsar=1,fps=60,format=yuv420p"
    )
    audio_filter = f"atrim=start={preroll_seconds:.6f},asetpts=PTS-STARTPTS"
    command = [
        str(snapshot["ffmpeg"]), "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(input_path),
        "-vf", video_filter,
        "-af", audio_filter,
        "-c:v", "libx264", "-preset", "fast", "-profile:v", "high", "-level:v", "4.2",
        "-b:v", "15M", "-maxrate", "18M", "-bufsize", "30M",
        "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
        "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
        "-c:a", "aac", "-b:a", "320k", "-ar", "48000", "-ac", "2",
        "-movflags", "+faststart",
        "-progress", "pipe:1", "-nostats", str(temp_output),
    ]
    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    recent_output: list[str] = []
    try:
        process = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=creation_flags,
        )
        assert process.stdout is not None
        for raw_line in process.stdout:
            line = raw_line.strip()
            if not line:
                continue
            recent_output.append(line)
            recent_output = recent_output[-20:]
            if line.startswith(("out_time_ms=", "out_time_us=")):
                try:
                    encoded_seconds = int(line.split("=", 1)[1]) / 1_000_000
                    progress = min(99, max(0, round(encoded_seconds / duration_seconds * 100)))
                except ValueError:
                    continue
                with VIDEO_EXPORT_LOCK:
                    current = VIDEO_EXPORT_JOBS.get(job_id)
                    if current:
                        current["progress"] = progress
                        current["updatedAt"] = utc_now()
        return_code = process.wait()
        if return_code != 0 or not temp_output.is_file() or temp_output.stat().st_size <= 0:
            detail = "\n".join(recent_output[-8:]) or f"FFmpeg exited with code {return_code}"
            raise RuntimeError(detail)

        output_path.parent.mkdir(parents=True, exist_ok=True)
        os.replace(temp_output, output_path)
        cache_buster = int(time.time() * 1000)
        output_url = (
            f"./exports/video/{snapshot['eventType']}/{snapshot['eventId']}.mp4?v={cache_buster}"
        )
        with VIDEO_EXPORT_LOCK:
            current = VIDEO_EXPORT_JOBS.get(job_id)
            if current:
                current["state"] = "ready"
                current["stage"] = "视频已导出"
                current["progress"] = 100
                current["outputUrl"] = output_url
                current["outputPath"] = str(output_path)
                current["updatedAt"] = utc_now()
    except Exception as error:
        if temp_output.is_file():
            temp_output.unlink()
        with VIDEO_EXPORT_LOCK:
            current = VIDEO_EXPORT_JOBS.get(job_id)
            if current:
                current["state"] = "error"
                current["stage"] = "MP4 封装失败"
                current["error"] = str(error)[:2000]
                current["updatedAt"] = utc_now()
    finally:
        if input_path.is_file():
            input_path.unlink()


# LOCAL_MONITOR_BEGIN
def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def empty_monitor_state() -> dict[str, object]:
    return {
        "version": MONITOR_STATE_VERSION,
        "initialized": False,
        "initializedAt": "",
        "lastObservedAt": "",
        "lastFullObservationAt": "",
        "assetVersion": "",
        "entries": {},
        "metadata": {},
        "cardResources": {},
        "resourceRequests": {},
        "listenerStatus": {},
        "lastEnrichmentAt": "",
        "enrichmentStatus": {},
    }


def migrate_monitor_state(data: dict[str, object]) -> dict[str, object]:
    try:
        previous_version = int(data.get("version") or 1)
    except (TypeError, ValueError):
        previous_version = 1
    if previous_version < 4:
        entries = data.get("entries") if isinstance(data.get("entries"), dict) else {}
        # v3 treated DataSite metadata/resource enrichment as a page-game
        # update.  This created a false "latest ten cards" log.  DataSite is
        # now enrichment-only, so remove those synthetic timestamps.
        for row in entries.values():
            if not isinstance(row, dict):
                continue
            if (
                str(row.get("updateKind") or "") == "implementation"
                and str(row.get("metadataSource") or "") == "shinycolors.moe"
            ):
                row["unread"] = False
                row["updateDetectedAt"] = ""
                row["updateKind"] = "baseline"
                row["implementationChanges"] = ""

        for detected_at, keys in MONITOR_V3_RECOVERY_UPDATES.items():
            for event_type, event_id in keys:
                row = entries.get(f"{event_type}/{event_id}")
                if not isinstance(row, dict):
                    continue
                row["updateDetectedAt"] = detected_at
                row["updateKind"] = "recovered"
                row["implementationChanges"] = ""
                row["unread"] = False
                if event_id == "301302801":
                    # The scenario JSON was preloaded, while the corresponding
                    # card resource/main data had not yet been implemented.
                    row["staticCardStatus"] = "missing"
                    row["dynamicCardStatus"] = "not-applicable"
                    row["implementationSource"] = "baseline-recovery"
                    row["updateKind"] = "preload"
        data["entries"] = entries
    if previous_version < 5:
        entries = data.get("entries") if isinstance(data.get("entries"), dict) else {}
        # v4 added the derived pageImplementationStatus field after many cards
        # had already received a complete official resource audit. Its first
        # appearance was incorrectly treated as a new implementation event,
        # which moved old baseline/recovered stories into today's update log.
        # Restore only this known synthetic transition; real new scenarios,
        # preloads and actual late implementations keep their original dates.
        for row in entries.values():
            if not isinstance(row, dict):
                continue
            if (
                str(row.get("updateKind") or "") == "implementation"
                and str(row.get("implementationChanges") or "") == "页游实装状态"
            ):
                row["unread"] = False
                row["updateDetectedAt"] = ""
                row["updateKind"] = "baseline"
                row["implementationChanges"] = ""

        # Recovered 2026-08-07 stories have an intentionally fixed discovery
        # date. Reapply it after removing the same synthetic status change so
        # clicking "补全全库名称" can never move that batch to another day.
        for detected_at, keys in MONITOR_V3_RECOVERY_UPDATES.items():
            for event_type, event_id in keys:
                row = entries.get(f"{event_type}/{event_id}")
                if not isinstance(row, dict):
                    continue
                row["updateDetectedAt"] = detected_at
                row["unread"] = False
                row["implementationChanges"] = ""
                if event_id == "301302801":
                    row["updateKind"] = "preload"
                else:
                    row["updateKind"] = "recovered"
        data["entries"] = entries
    if previous_version < 6:
        entries = data.get("entries") if isinstance(data.get("entries"), dict) else {}
        # Metadata and card-resource completion belong to the scenario's
        # original discovery batch.  Earlier versions replaced that date with
        # the completion time and consequently created a second update-log
        # day.  Remove those synthetic implementation-only entries.
        for row in entries.values():
            if not isinstance(row, dict):
                continue
            if str(row.get("updateKind") or "") == "implementation":
                row["unread"] = False
                row["updateDetectedAt"] = ""
                row["updateKind"] = "baseline"
                row["implementationChanges"] = ""

        # Restore the known 2026-08-07 discovery batch.  A formerly preloaded
        # card whose official resource is now present stays on 08/07 but is no
        # longer labelled as preloaded.
        for detected_at, keys in MONITOR_V3_RECOVERY_UPDATES.items():
            for event_type, event_id in keys:
                row = entries.get(f"{event_type}/{event_id}")
                if not isinstance(row, dict):
                    continue
                row["updateDetectedAt"] = detected_at
                row["unread"] = False
                row["implementationChanges"] = ""
                if (
                    event_id == "301302801"
                    and str(row.get("staticCardStatus") or "") != "available"
                ):
                    row["updateKind"] = "preload"
                else:
                    row["updateKind"] = "recovered"
        data["entries"] = entries
    if previous_version < 7:
        # Repair derived availability only; discovery dates/read flags stay put.
        resources = data.setdefault('cardResources', {})
        for key, resource in list(resources.items()):
            resources[key] = monitor_local_card_resource(resource)
        for row in data.get('entries', {}).values():
            if row.get('cardType') not in {'Produce', 'Support'} or not row.get('cardId'):
                continue
            key = f"{row['cardType']}/{row['cardId']}"
            if key not in resources:
                resources[key] = monitor_local_card_resource({
                    'key': key, **{k: row[k] for k in ('cardType', 'cardId', 'staticCardStatus', 'dynamicCardStatus') if k in row}})
            row.update(monitor_resource_fields(data, row))
    data["version"] = MONITOR_STATE_VERSION
    return data


def read_monitor_state() -> dict[str, object]:
    if not MONITOR_STATE.exists():
        return empty_monitor_state()
    try:
        data = json.loads(MONITOR_STATE.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not isinstance(data.get("entries"), dict):
            raise ValueError("invalid monitor state")
        if not isinstance(data.get("metadata"), dict):
            data["metadata"] = {}
        if not isinstance(data.get("cardResources"), dict):
            data["cardResources"] = {}
        if not isinstance(data.get("resourceRequests"), dict):
            data["resourceRequests"] = {}
        if not isinstance(data.get("listenerStatus"), dict):
            data["listenerStatus"] = {}
        if not isinstance(data.get("enrichmentStatus"), dict):
            data["enrichmentStatus"] = {}
        data["lastEnrichmentAt"] = str(data.get("lastEnrichmentAt") or "")
        return migrate_monitor_state(data)
    except Exception:
        return empty_monitor_state()


def known_scenario_types(event_id: object) -> list[str]:
    safe_id = validate_key(event_id, "eventId")
    result = {
        str(row.get("eventType") or "").strip()
        for row in (read_monitor_state().get("entries") or {}).values()
        if isinstance(row, dict) and row.get("officialScenarioConfirmed") is not False
        and str(row.get("eventId") or "").strip() == safe_id
    }
    return sorted(item for item in result if item)


def write_monitor_state(state: dict[str, object]) -> None:
    atomic_write_text(MONITOR_STATE, json.dumps(state, ensure_ascii=False, indent=2) + "\n")


def validate_monitor_row(value: object) -> dict[str, str]:
    if not isinstance(value, dict):
        raise ValueError("monitor entry must be an object")
    event_type = validate_key(value.get("eventType"), "eventType")
    event_id = validate_key(value.get("eventId"), "eventId")
    row = {"eventType": event_type, "eventId": event_id}
    for key in (
        "path", "characterId", "characterName", "characterNameJp", "cardType",
        "cardSequence", "storySequence", "cardId", "cardName", "cardRarity", "storyTitle",
        "metadataSource", "scenarioStatus", "metadataStatus", "cardNameStatus",
        "storyTitleStatus", "staticCardStatus", "dynamicCardStatus",
        "pageImplementationStatus", "activityImplementationStatus",
        "staticCardMirrorStatus", "dynamicCardMirrorStatus",
        "staticCardSyncStatus", "dynamicCardSyncStatus", "staticCardPath",
        "dynamicCardPath", "staticCardSaved", "dynamicCardSaved",
        "implementationSource", "updateKind", "implementationChanges",
        "implementationAuditAt",
    ):
        text = str(value.get(key) or "").strip()
        if len(text) > 500:
            raise ValueError(f"monitor field is too long: {key}")
        if text:
            row[key] = text
    row["key"] = f"{event_type}/{event_id}"
    return row


def validate_monitor_card_resource(value: object) -> dict[str, str]:
    if not isinstance(value, dict):
        raise ValueError("monitor card resource must be an object")
    card_type = str(value.get("cardType") or "").strip()
    if card_type not in {"Produce", "Support"}:
        raise ValueError("invalid monitor card resource type")
    card_id = validate_key(value.get("cardId"), "cardId")
    row = {"key": f"{card_type}/{card_id}", "cardType": card_type, "cardId": card_id}
    for key in (
        "staticCardStatus", "dynamicCardStatus", "staticCardPath",
        "dynamicCardPath", "staticCardSyncStatus", "dynamicCardSyncStatus",
        "staticCardSaved", "dynamicCardSaved", "implementationSource",
    ):
        text = str(value.get(key) or "").strip()
        if len(text) > 500:
            raise ValueError(f"monitor card resource field is too long: {key}")
        if text:
            row[key] = text
    return row


def observed_card_art_keys(rows, *, legacy=False) -> set[str]:
    """Only the inventory's own exact listed paths, never metadata's expected paths."""
    result = set()
    for row in rows:
        if (not isinstance(row, dict) or row.get("implementationSource") != "official-game-asset-map"
                or (legacy and not row.get("lastSeenAt"))):
            continue
        card_type, card_id = row.get("cardType"), str(row.get("cardId") or "")
        if card_type not in ("Produce", "Support") or not re.fullmatch(r"[0-9]{10}", card_id):
            continue
        parts = [("staticCard", "produce-still" if card_type == "Produce" else "support-still")]
        if card_type == "Produce":
            parts.append(("dynamicCard", "produce-movie"))
        for prefix, kind in parts:
            expected, _, _ = official_card_resource_definition(kind, card_id)
            if legacy and row.get(prefix + "Source") in ("local-import", "community-mirror"):
                # Legacy cache sync could populate an expected path even though
                # only the other kind on this card had actually been listed.
                continue
            # Legacy service promotes a local, validated file from listed to
            # available. This is evidence only alongside its observed inventory path.
            if (row.get(prefix + "Status") in (("listed", "available") if legacy else ("listed",))
                    and row.get(prefix + "Path") == expected):
                result.add(f"{kind}/{card_id}")
    return result


def record_card_art_inventory(state, rows, receipt_id, observed_at, asset_version):
    if receipt_id and (not isinstance(receipt_id, str) or not re.fullmatch(r"[0-9a-f]{32}", receipt_id)):
        raise ValueError("invalid inventoryReceiptId")
    current = observed_card_art_keys(rows)
    cache = state.get("cardResourceReceiptCache") or []
    if receipt_id:
        digest = hashlib.sha256((asset_version + "\n" + "\n".join(sorted(current))).encode("utf-8")).hexdigest()
        for receipt in cache:
            if receipt.get("id") == receipt_id:
                if receipt.get("digest") != digest:
                    raise ValueError("inventoryReceiptId reused for a different resource inventory")
                return receipt["keys"], receipt
    previous = state.get("cardResourceHistoryKeys")
    if isinstance(previous, list):
        seen = set(previous)
        has_baseline = True
    else:
        seen = observed_card_art_keys(state["cardResources"].values(), legacy=True)
        has_baseline = bool(seen) and bool(state.get("initialized"))
    new_keys = sorted(current - seen) if has_baseline else []
    if current:
        state["cardResourceHistoryKeys"] = sorted(seen | current)
    if new_keys:
        state["lastCardResourceDiscovery"] = {"observedAt": observed_at, "keys": new_keys}
    if receipt_id:
        state["cardResourceReceiptCache"] = [*cache[-15:], {"id": receipt_id, "digest": digest, "keys": new_keys}]
    return new_keys, None


def monitor_scenario_card_group(row: dict[str, object]) -> str:
    """Return the stable seven-digit group shared by one card's story rows."""
    event_id = str(row.get("eventId") or "").strip()
    if (
        str(row.get("eventType") or "") != "produce_events"
        or not re.fullmatch(r"[23]\d{8}", event_id)
    ):
        return ""
    return event_id[:7]


def monitor_card_resource_character(resource: dict[str, object]) -> str:
    """Read the character portion of an official card resource id.

    Scenario group numbers and card resource serials are different namespaces;
    only the card type plus this character id is a valid cross-namespace key.
    """
    card_type = str(resource.get("cardType") or "")
    card_id = str(resource.get("cardId") or "").strip()
    pattern = r"10[2-5](\d{3})\d{3}0" if card_type == "Produce" else r"20[3-5](\d{3})\d{3}0"
    match = re.fullmatch(pattern, card_id)
    return match.group(1) if match else ""


def correlate_monitor_resource_delta(
    existing_entries: dict[str, object],
    observation_rows: list[dict[str, object]],
    card_resources: dict[str, object],
    new_resource_keys: list[str] | set[str],
) -> dict[str, str]:
    """Join new scenario groups to new official resources when the join is unique.

    This intentionally never compares a scenario group's trailing sequence with
    a card resource's serial: those numbers are unrelated.  A correlation is
    accepted only when one newly observed official resource and one unresolved
    current-update scenario group share the same card type and character.
    """
    groups: dict[tuple[str, str], dict[str, dict[str, object]]] = {}
    assigned_card_ids: set[str] = set()
    for value in existing_entries.values():
        if not isinstance(value, dict):
            continue
        card_id = str(value.get("cardId") or "").strip()
        if card_id:
            assigned_card_ids.add(card_id)

    for row in observation_rows:
        group_key = monitor_scenario_card_group(row)
        card_type = str(row.get("cardType") or "").strip()
        character_id = str(row.get("characterId") or "").strip()
        card_id = str(row.get("cardId") or "").strip()
        if card_id:
            assigned_card_ids.add(card_id)
            continue
        if not group_key or card_type not in {"Produce", "Support"} or not character_id:
            continue
        key = str(row.get("key") or f"{row.get('eventType')}/{row.get('eventId')}")
        old = existing_entries.get(key)
        current_update = not isinstance(old, dict) or bool(
            str(old.get("updateDetectedAt") or "").strip()
            or str(old.get("updateKind") or "") in {"scenario", "preload", "recovered"}
        )
        if not current_update:
            continue
        groups.setdefault((card_type, character_id), {})[group_key] = row

    resources: dict[tuple[str, str], list[str]] = {}
    for resource_key in new_resource_keys:
        resource = card_resources.get(str(resource_key))
        if not isinstance(resource, dict):
            continue
        card_id = str(resource.get("cardId") or "").strip()
        card_type = str(resource.get("cardType") or "").strip()
        character_id = monitor_card_resource_character(resource)
        if (
            not card_id
            or card_id in assigned_card_ids
            or not character_id
            or str(resource.get("staticCardStatus") or "") not in {"available", "listed"}
        ):
            continue
        resources.setdefault((card_type, character_id), []).append(card_id)

    correlations: dict[str, str] = {}
    for signature, resource_ids in resources.items():
        candidate_groups = groups.get(signature, {})
        unique_resources = sorted(set(resource_ids))
        if len(candidate_groups) != 1 or len(unique_resources) != 1:
            continue
        group_key = next(iter(candidate_groups))
        correlations[group_key] = unique_resources[0]
    return correlations


def monitor_card_library_fields(
    row: dict[str, object],
    cards: dict[str, object] | None = None,
) -> dict[str, object]:
    """Attach the locally known card identity to a lightweight scenario row."""
    event_id = str(row.get("eventId") or "")
    if str(row.get("eventType") or "") != "produce_events" or not re.fullmatch(r"[23]\d{8}", event_id):
        return row
    source = cards
    if source is None:
        cached = read_library_group_metadata().get("cards") or {}
        source = cached if isinstance(cached, dict) else {}
    card = source.get(event_id[:7]) if isinstance(source, dict) else None
    if not isinstance(card, dict):
        return row
    result = dict(row)
    for key in ("cardId", "cardName", "cardType", "characterId", "characterName"):
        value = str(card.get(key) or "").strip()
        if value and not str(result.get(key) or "").strip():
            result[key] = value
    return result


def valid_card_resource_file(destination: Path, movie: bool = False) -> bool:
    try:
        if not destination.is_file() or not 512 <= destination.stat().st_size <= MAX_BODY_SIZE:
            return False
        with destination.open('rb') as stream:
            header = stream.read(16)
        return header[4:8] == b'ftyp' if movie else (header.startswith((b'\xff\xd8', b'\x89PNG')) or
                   header[:4] == b'RIFF' and header[8:12] == b'WEBP')
    except OSError:
        return False


def monitor_local_card_resource(row: dict[str, object]) -> dict[str, object]:
    result = dict(row)
    card_id, card_type = str(row.get("cardId") or ""), row.get("cardType")
    if not re.fullmatch(r"\d{10}", card_id) or card_type not in {"Produce", "Support"}:
        return result
    folder = "idols" if card_type == "Produce" else "support_idols"
    paths = {"staticCard": f"images/content/{folder}/card/{card_id}.jpg"}
    if card_type == "Produce":
        paths["dynamicCard"] = f"movies/idols/card/{card_id}.mp4"
    for prefix, relative in paths.items():
        destination = ASSET_ROOT / relative
        valid = valid_card_resource_file(destination, prefix == 'dynamicCard')
        if valid:
            result.update({f"{prefix}Status": "available", f"{prefix}SyncStatus": "synced",
                           f"{prefix}Saved": f"assets/{relative}", f"{prefix}Verification": "verified"})
        else:
            result[f"{prefix}Verification"] = "unverified"
            if result.get(f"{prefix}Status") == "available":
                result[f"{prefix}Status"] = "listed"
            if result.get(f"{prefix}SyncStatus") == "synced":
                result[f"{prefix}SyncStatus"] = "missing"
            result.pop(f"{prefix}Saved", None)
    result.update(monitor_card_release_fields(result))
    return result


def monitor_card_release_fields(row: dict[str, object]) -> dict[str, str]:
    # A known not-before time never grants availability on its own.
    release_at = str(row.get('cardReleaseAt') or '')
    schedule_path = METADATA_ROOT / 'card-release-schedule.json'
    try:
        stamp = schedule_path.stat().st_mtime_ns
        cached = getattr(monitor_card_release_fields, '_cache', None)
        if not cached or cached[:2] != (schedule_path, stamp):
            cached = (schedule_path, stamp, json.loads(schedule_path.read_text(encoding='utf-8')))
            monitor_card_release_fields._cache = cached
        release_at = str(cached[2].get('cards', {}).get(str(row.get('cardId') or ''), {}).get('notBefore') or release_at)
    except (OSError, ValueError, AttributeError):
        pass
    future = False
    if release_at:
        try:
            future = datetime.fromisoformat(release_at.replace('Z', '+00:00')).timestamp() > time.time()
        except ValueError:
            pass
    status = 'missing' if future else 'available' if row.get('staticCardVerification') == 'verified' else (
        'missing' if row.get('staticCardStatus') == 'missing' or row.get('updateKind') == 'preload' else 'pending')
    return {'cardReleaseAt': release_at, 'pageImplementationStatus': status}


def enqueue_recent_monitor_stills(state: dict[str, object], new_keys: list[str], now: str, *, listed_now=()) -> int:
    candidates = set(new_keys)
    for row in state["entries"].values():
        if row.get("officialScenarioConfirmed") is False or not row.get("cardId") or not row.get("updateDetectedAt"):
            continue
        try:
            age = time.time() - datetime.fromisoformat(str(row["updateDetectedAt"]).replace("Z", "+00:00")).timestamp()
        except ValueError:
            continue
        if 0 <= age <= 30 * 86400:
            key = f'{row.get("cardType")}/{row["cardId"]}'
            if row.get("cardType") not in {"Produce", "Support"} or not re.fullmatch(r"\d{10}", str(row["cardId"])):
                continue
            # Exact, previously matched identity can be probed even when the
            # current inventory has not exposed this path yet. Never guess IDs.
            state['cardResources'].setdefault(key, dict(key=key, cardType=row['cardType'], cardId=row['cardId'],
                                                       staticCardStatus='pending', implementationSource='known-card-id-probe'))
            candidates.add(key)
    resources = state["cardResources"]
    requests = state.setdefault("resourceRequests", {})
    enqueued = 0
    candidates.update(listed_now)
    for key in sorted(candidates, key=lambda key: (key in listed_now, str(resources.get(key, {}).get("firstSeenAt", "")), key), reverse=True):
        row = resources.get(key, {})
        if not re.fullmatch(r"\d{10}", str(row.get('cardId') or '')) or row.get('cardType') not in {'Produce', 'Support'}:
            continue
        row = resources[key] = monitor_local_card_resource(row)
        if row.get("staticCardSyncStatus") == "synced":
            continue
        kind = "produce-still" if row["cardType"] == "Produce" else "support-still"
        request_key = f'{kind}/{row["cardId"]}'
        if requests.get(request_key, {}).get("status") == "pending":
            continue
        if enqueued >= 20:
            break
        relative, _, _ = official_card_resource_definition(kind, row["cardId"])
        requests[request_key] = {"key": request_key, "kind": kind, "cardId": row["cardId"],
                                 "path": relative, "status": "pending", "requestedAt": now}
        enqueued += 1
    return enqueued


def monitor_resource_fields(
    state: dict[str, object],
    row: dict[str, object],
    official_inventory_complete: bool = False,
) -> dict[str, object]:
    card_type = str(row.get("cardType") or "")
    card_id = str(row.get("cardId") or "")
    if not card_type or not card_id:
        return row
    resource = (state.get("cardResources") or {}).get(f"{card_type}/{card_id}")
    if isinstance(resource, dict):
        combined = {**row, **{k: v for k, v in resource.items()
                    if k.startswith(('staticCard', 'dynamicCard')) or k in {'cardId', 'cardType', 'cardReleaseAt', 'implementationSource'}}}
        return {**combined, **monitor_card_release_fields(combined)}
    if not official_inventory_complete:
        return {**row, **monitor_card_release_fields(row)}
    # A 0.6+ listener observation contains the complete official card-resource
    # inventory. A known card id absent from that inventory is a preloaded but
    # not-yet-implemented card, rather than an unknown DataSite state.
    return {
        **row,
        "staticCardStatus": "missing",
        "dynamicCardStatus": "missing" if card_type == "Produce" else "not-applicable",
        "pageImplementationStatus": "missing",
        "implementationSource": "official-game-asset-map",
    }


def monitor_public_state(state: dict[str, object], limit: int = MAX_MONITOR_ENTRIES) -> dict[str, object]:
    entries = list((state.get("entries") or {}).values())
    entries.sort(key=lambda row: (
        1 if row.get("unread") else 0,
        str(row.get("firstSeenAt") or ""),
        str(row.get("key") or ""),
    ), reverse=True)
    unread_count = sum(1 for row in entries if row.get("unread"))
    return {
        "initialized": bool(state.get("initialized")),
        "initializedAt": state.get("initializedAt") or "",
        "lastObservedAt": state.get("lastObservedAt") or "",
        "lastFullObservationAt": state.get("lastFullObservationAt") or "",
        "lastCardResourceDiscovery": state.get("lastCardResourceDiscovery") or {"observedAt": "", "keys": []},
        "assetVersion": state.get("assetVersion") or "",
        "totalCount": len(entries),
        "unreadCount": unread_count,
        "items": entries[:limit],
        "listenerStatus": state.get("listenerStatus") or {},
        "lastEnrichmentAt": state.get("lastEnrichmentAt") or "",
        "enrichmentStatus": state.get("enrichmentStatus") or {},
        "enrichmentRunning": MONITOR_ENRICHMENT_RUNNING,
    }


def update_game_monitor_status(payload: dict[str, object]) -> dict[str, object]:
    allowed_stages = {
        "script-started", "webpack-captured", "webpack-missed", "asset-map-found",
        "inventory-waiting", "asset-map-missing", "empty-asset-map", "scan-error", "baseline-sent",
        "local-http-error",
    }
    stage = str(payload.get("stage") or "").strip()
    if stage not in allowed_stages:
        raise ValueError("unsupported listener status")
    status = {
        "stage": stage,
        "message": str(payload.get("message") or "").strip()[:500],
        "scriptVersion": str(payload.get("scriptVersion") or "").strip()[:50],
        "pageUrl": str(payload.get("pageUrl") or "").strip()[:1000],
        "reportedAt": utc_now(),
    }
    details = payload.get("details")
    if isinstance(details, dict):
        status["details"] = {str(key)[:100]: str(value)[:500] for key, value in details.items()}
    with MONITOR_STATE_LOCK:
        state = read_monitor_state()
        state["listenerStatus"] = status
        write_monitor_state(state)
    return monitor_public_state(state)


MONITOR_IMPLEMENTATION_FIELDS = {
    "cardName": "卡名",
    "storyTitle": "单话标题",
    "metadataStatus": "卡片主数据",
    "staticCardStatus": "页游静态卡图",
    "dynamicCardStatus": "页游动态卡图",
}


def monitor_implementation_changes(old: dict[str, object], new: dict[str, object]) -> list[str]:
    changes: list[str] = []
    for key, label in MONITOR_IMPLEMENTATION_FIELDS.items():
        before = str(old.get(key) or "").strip()
        after = str(new.get(key) or "").strip()
        if before == after or not after:
            continue
        if key in {"cardName", "storyTitle"} and before:
            changes.append(f"{label}更新")
        elif after in {"available", "synced"} or key in {"cardName", "storyTitle"}:
            changes.append(label)
    return changes


def merge_monitor_entry(
    old: dict[str, object] | None,
    row: dict[str, object],
    observed_at: str,
    was_initialized: bool,
    official_inventory_complete: bool = False,
) -> tuple[dict[str, object], bool]:
    if old is None:
        result = {
            **row,
            "firstSeenAt": observed_at,
            "lastSeenAt": observed_at,
            "unread": was_initialized,
            "updateDetectedAt": observed_at if was_initialized else "",
            "updateKind": "scenario" if was_initialized else "baseline",
            "implementationChanges": "剧情 JSON" if was_initialized else "",
        }
        return result, was_initialized
    combined = {**old, **row}
    is_card = (
        str(combined.get("eventType") or "") == "produce_events"
        and bool(re.fullmatch(r"[23]\d{8}", str(combined.get("eventId") or "")))
    )
    first_official_audit = (
        was_initialized
        and official_inventory_complete
        and is_card
        and not str(old.get("implementationAuditAt") or "")
        and not str(old.get("updateDetectedAt") or "")
        and str(combined.get("staticCardStatus") or "") in {"available", "missing"}
    )
    if first_official_audit:
        preloaded = str(combined.get("staticCardStatus") or "") == "missing"
        return {
            **combined,
            "firstSeenAt": old.get("firstSeenAt") or observed_at,
            "lastSeenAt": observed_at,
            "implementationAuditAt": observed_at,
            "unread": bool(old.get("unread")) or preloaded,
            "updateDetectedAt": observed_at if preloaded else old.get("updateDetectedAt") or "",
            "updateKind": "preload" if preloaded else old.get("updateKind") or "baseline",
            "implementationChanges": "页游未实装" if preloaded else old.get("implementationChanges") or "",
        }, preloaded
    # Enrichment and resource implementation update the existing row in place.
    # Only discovery of a new scenario JSON creates an update-log date.
    implemented_now = (
        str(old.get("updateKind") or "") == "preload"
        and str(combined.get("pageImplementationStatus") or "") == "available"
    )
    return {
        **combined,
        "firstSeenAt": old.get("firstSeenAt") or observed_at,
        "lastSeenAt": observed_at,
        "unread": bool(old.get("unread")),
        "updateDetectedAt": old.get("updateDetectedAt") or "",
        "updateKind": "recovered" if implemented_now else old.get("updateKind") or "",
        "implementationChanges": "" if implemented_now else old.get("implementationChanges") or "",
    }, False


def monitor_observation_reply(state, compact, delta):
    if not compact:
        return {**monitor_public_state(state), **delta}
    entries = state["entries"]
    pending = sum(1 for row in entries.values() if row.get("officialScenarioConfirmed") is not False
                  and row.get("eventType") == "produce_events"
                  and re.fullmatch(r"[23]\d{8}", str(row.get("eventId") or "")) and row.get("updateDetectedAt")
                  and (not row.get("cardName") or not row.get("storyTitle") or row.get("staticCardStatus") != "available"
                       or row.get("cardType") == "Produce" and row.get("dynamicCardStatus") not in {"available", "not-applicable"}))
    return {"totalCount": len(entries), "pendingImplementationCount": pending, **delta}


def save_observed_official_titles(raw_metadata):
    captured_cards, captured_stories = monitor_card_metadata_snapshot({
        str(index): validate_monitor_row(value)
        for index, value in enumerate(raw_metadata)
    })
    if captured_stories:
        store_scenario_metadata(captured_stories)
    representative_by_card_id = {
        str(row.get("cardId") or ""): str(row.get("eventId") or "")
        for row in captured_stories
        if str(row.get("cardId") or "") and str(row.get("eventId") or "")
    }
    for card in captured_cards.values():
        representative = representative_by_card_id.get(str(card.get("cardId") or ""), "")
        if representative:
            persist_card_library_metadata(
                representative, card.get("rawCardName", ""), card.get("cardId", ""),
                str(card.get("source") or "official-game-api"),
            )


def observe_game_updates(payload: dict[str, object]) -> dict[str, object]:
    raw_entries = payload.get("entries")
    raw_metadata = payload.get("metadata") or []
    raw_resources = payload.get("resources") or []
    if not isinstance(raw_entries, list) or not isinstance(raw_metadata, list) or not isinstance(raw_resources, list):
        raise ValueError("entries, metadata and resources must be arrays")
    if any(len(rows) > MAX_MONITOR_ENTRIES for rows in (raw_entries, raw_metadata, raw_resources)):
        raise ValueError("monitor observation is too large")
    if payload.get("metadataOnly"):
        raw_resources = []  # A title/metadata receipt cannot establish inventory evidence.

    observed_at = utc_now()
    with MONITOR_STATE_LOCK:
        state = read_monitor_state()
        was_initialized = bool(state.get("initialized"))
        official_inventory_complete = bool(raw_resources)
        observed_resources = [validate_monitor_card_resource(value) for value in raw_resources]
        receipt_id = "" if payload.get("metadataOnly") else payload.get("inventoryReceiptId") or ""
        new_card_art_keys, replay = (([], None) if payload.get("metadataOnly") else record_card_art_inventory(
            state, observed_resources, receipt_id, observed_at, str(payload.get("assetVersion") or "")[:100]))
        if replay is not None:
            return monitor_observation_reply(state, payload.get("compactResponse"), {
                **replay["ack"], "newCardResourceKeys": new_card_art_keys, "inventoryReceiptId": receipt_id,
            })
        library_metadata = read_library_group_metadata()
        library_cards = library_metadata.get("cards") if isinstance(library_metadata, dict) else {}
        if not isinstance(library_cards, dict):
            library_cards = {}
        entries = state.setdefault("entries", {})
        metadata = state.setdefault("metadata", {})
        card_resources = state.setdefault("cardResources", {})

        new_resource_keys: list[str] = []
        for resource in observed_resources:
            old = card_resources.get(resource["key"])
            if not isinstance(old, dict):
                old = {}
                if was_initialized:
                    new_resource_keys.append(resource["key"])
            card_resources[resource["key"]] = monitor_local_card_resource({
                **old,
                **resource,
                "firstSeenAt": old.get("firstSeenAt") or observed_at,
                "lastSeenAt": observed_at,
                "updatedAt": observed_at,
            })

        for value in raw_metadata:
            row = monitor_card_library_fields(validate_monitor_row(value), library_cards)
            old = metadata.get(row["key"], {})
            metadata[row["key"]] = {**old, **row, "updatedAt": observed_at}

        entry_rows = []
        for value in raw_entries:
            row = monitor_card_library_fields(validate_monitor_row(value), library_cards)
            entry_rows.append({**entries.get(row["key"], {}), **row})
        # Official page asset paths contain exact card ids but no story ids.
        # Correlate only the delta from this observation, and only when card
        # type + character leaves one resource and one unresolved story group.
        correlations = correlate_monitor_resource_delta(
            entries,
            [{**row, **metadata.get(str(row.get("key") or ""), {})} for row in entry_rows],
            card_resources,
            new_resource_keys,
        )
        if correlations:
            for row in entry_rows:
                group_key = monitor_scenario_card_group(row)
                if group_key in correlations and not str(row.get("cardId") or "").strip():
                    row["cardId"] = correlations[group_key]
                    row["implementationSource"] = "official-game-asset-delta"

        new_keys: list[str] = []
        changed_keys: list[str] = []
        for row in entry_rows:
            key = row["key"]
            combined = monitor_resource_fields(
                state, {**row, **metadata.get(key, {})}, official_inventory_complete
            )
            old = entries.get(key)
            if old and old.get("officialScenarioConfirmed") is False:
                if payload.get("metadataOnly"):
                    continue
                # Only an actual inventory row confirms this *story*. Seeing a
                # card name, a different episode, or even its image does not.
                combined.update(officialScenarioConfirmed=True, officialScenarioConfirmedAt=observed_at,
                                scenarioStatus="available", updateKind="scenario",
                                implementationChanges="页游清单确认剧情 JSON")
                combined.update(firstSeenAt=old["firstSeenAt"], lastSeenAt=observed_at,
                                updateDetectedAt=observed_at, unread=True)
                entries[key] = combined
                new_keys.append(key)
                continue
            merged, changed = merge_monitor_entry(
                entries.get(key), combined, observed_at, was_initialized, official_inventory_complete
            )
            entries[key] = merged
            if old is None and merged.get("updateKind") == "scenario":
                new_keys.append(key)
            elif changed:
                changed_keys.append(key)

        for key, extra in metadata.items():
            if key not in entries:
                continue
            if entries[key].get("officialScenarioConfirmed") is False:
                continue
            merged, changed = merge_monitor_entry(
                entries[key],
                monitor_resource_fields(state, {**entries[key], **monitor_card_library_fields(extra, library_cards)}, official_inventory_complete),
                observed_at,
                was_initialized,
                official_inventory_complete,
            )
            entries[key] = merged
            if changed and key not in changed_keys:
                changed_keys.append(key)

        full_observation = bool(raw_entries) and not payload.get("metadataOnly")
        if full_observation:
            state["lastFullObservationAt"] = observed_at
        baseline_observation = full_observation or (bool(raw_resources) and not payload.get("metadataOnly"))
        if not was_initialized and baseline_observation:
            state["initialized"] = True
            state["initializedAt"] = observed_at
        state["lastObservedAt"] = observed_at
        if payload.get("assetVersion"):
            state["assetVersion"] = str(payload["assetVersion"])[:100]
        new_stills = {("Produce/" if key.startswith("produce-") else "Support/") + key.split("/")[1]
                      for key in new_card_art_keys if "-still/" in key}
        automatic_static_requests = enqueue_recent_monitor_stills(state, new_resource_keys, observed_at, listed_now=new_stills)
        delta = {
            "baselineCreated": not was_initialized and bool(baseline_observation),
            "newCount": len(new_keys), "newKeys": new_keys,
            "implementationChangeCount": len(changed_keys), "implementationChangeKeys": changed_keys,
            "resourceCorrelationCount": len(correlations), "resourceCorrelationGroups": sorted(correlations),
            "automaticStaticRequests": automatic_static_requests,
        }
        if receipt_id:
            state["cardResourceReceiptCache"][-1]["ack"] = delta
        # Do not seal the receipt until all title artifacts are durable. If
        # this fails the same snapshot can be resubmitted without losing its delta.
        if raw_metadata:
            save_observed_official_titles(raw_metadata)
        write_monitor_state(state)
    public = monitor_observation_reply(state, payload.get("compactResponse"), {
        **delta, "newCardResourceKeys": new_card_art_keys, "inventoryReceiptId": receipt_id,
    })
    # The shared official queue owns media sync; do not also launch a mirror
    # download worker for the same cards.
    # New content should not wait for a previous batch's ten-minute cooldown.
    # The worker's single-flight guard still prevents overlapping requests.
    maybe_start_monitor_enrichment(force=bool(new_keys or new_resource_keys))
    return public


def acknowledge_game_updates() -> dict[str, object]:
    with MONITOR_STATE_LOCK:
        state = read_monitor_state()
        for row in (state.get("entries") or {}).values():
            row["unread"] = False
        write_monitor_state(state)
    return monitor_public_state(state)
# LOCAL_MONITOR_END


def ensure_speaker_archive() -> None:
    with SPEAKER_LOCK:
        _ensure_speaker_archive()


def _ensure_speaker_archive() -> None:
    SPEAKER_ROOT.mkdir(parents=True, exist_ok=True)
    if SPEAKER_CSV.exists():
        return
    if LEGACY_SPEAKER_CSV.exists():
        shutil.copyfile(LEGACY_SPEAKER_CSV, SPEAKER_CSV)
        return
    with SPEAKER_CSV.open("w", encoding="utf-8", newline="") as stream:
        csv.writer(stream, lineterminator="\n").writerow(["name", "trans"])


def validate_key(value: object, label: str) -> str:
    text = str(value or "").strip()
    if not SAFE_KEY.fullmatch(text):
        raise ValueError(f"Invalid {label}: {text!r}")
    return text


def validated_asset_path(value: str) -> Path:
    normalized = str(value or "").replace("\\", "/").lstrip("/")
    pure = PurePosixPath(normalized)
    if not pure.parts or pure.parts[0] not in ALLOWED_ASSET_ROOTS:
        raise ValueError("Unsupported asset path")
    if any(part in {"", ".", ".."} for part in pure.parts):
        raise ValueError("Unsafe asset path")
    if any(':' in part for part in pure.parts):
        raise ValueError("Unsafe asset path")
    return viewer_path(PROJECT_ROOT, ASSET_ROOT / Path(*pure.parts))


def read_speaker_rows() -> list[dict[str, str]]:
    with SPEAKER_LOCK:
        return _read_speaker_rows()


def _read_speaker_rows() -> list[dict[str, str]]:
    ensure_speaker_archive()
    with SPEAKER_CSV.open("r", encoding="utf-8-sig", newline="") as stream:
        rows = []
        for row in csv.DictReader(stream):
            name = str(row.get("name") or "").strip()
            trans = str(row.get("trans") or "").strip()
            if name:
                rows.append({"name": name, "trans": trans})
        return rows


def write_speaker_rows(updates: list[dict[str, object]]) -> list[dict[str, str]]:
    with SPEAKER_LOCK:
        return _write_speaker_rows(updates)


def _write_speaker_rows(updates: list[dict[str, object]]) -> list[dict[str, str]]:
    existing = read_speaker_rows()
    ordered_names = [row["name"] for row in existing]
    mapping = {row["name"]: row["trans"] for row in existing}
    for row in updates:
        name = str(row.get("name") or "").strip()
        trans = str(row.get("trans") or "").strip()
        if not name or not trans:
            continue
        if name not in mapping:
            ordered_names.append(name)
        mapping[name] = trans

    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    writer.writerow(["name", "trans"])
    writer.writerows((name, mapping[name]) for name in ordered_names)
    atomic_write_text(SPEAKER_CSV, stream.getvalue())
    return [{"name": name, "trans": mapping[name]} for name in ordered_names]


def atomic_write_text(destination: Path, content: str) -> None:
    atomic_write_bytes(destination, content.encode("utf-8"))


def atomic_write_bytes(destination: Path, content: bytes) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    # Unique sibling files + bounded striped locks: no shared .tmp collisions.
    key = os.path.normcase(str(destination.resolve()))
    with FILE_WRITE_LOCKS[hash(key) % len(FILE_WRITE_LOCKS)]:
        fd, name = tempfile.mkstemp(prefix=f".{destination.name}.", suffix=".tmp", dir=destination.parent)
        temporary = Path(name)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(content)
            for attempt in range(6):
                try:
                    os.replace(temporary, destination)
                    break
                except PermissionError:
                    if attempt == 5:
                        raise
                    # Windows can briefly hold a reader's file handle at replace.
                    time.sleep(0.02)
        finally:
            temporary.unlink(missing_ok=True)


def request_public_json(url: str, max_bytes: int = 24 * 1024 * 1024) -> object:
    request = Request(url, headers={
        "User-Agent": "Mozilla/5.0 ShinyScenarioWorkshop/1.0",
        "Accept": "application/json",
    })
    with EXTERNAL_REQUEST_SLOTS, urlopen(request, timeout=20) as response:
        content = response.read(max_bytes + 1)
    if len(content) > max_bytes:
        raise ValueError("Public metadata response is too large")
    return json.loads(content.decode("utf-8-sig"))


def empty_library_group_metadata() -> dict[str, object]:
    return {
        "version": 1,
        "generatedAt": "",
        "cards": {},
        "activities": {},
        "errors": [],
    }


def read_library_group_metadata() -> dict[str, object]:
    if not LIBRARY_GROUP_METADATA_CACHE.exists():
        return empty_library_group_metadata()
    try:
        value = json.loads(LIBRARY_GROUP_METADATA_CACHE.read_text(encoding="utf-8-sig"))
        if not isinstance(value, dict):
            raise ValueError("invalid library metadata")
        raw_cards = value.get("cards") if isinstance(value.get("cards"), dict) else {}
        # Older builds guessed the scenario group from a card's position in
        # idolInfo.cardLists.  P-Cup and other cards without scenario commus
        # shift that position, so those labels are not trustworthy.
        value["cards"] = {
            key: metadata for key, metadata in raw_cards.items()
            if isinstance(metadata, dict)
            and str(metadata.get("source") or "") != "shinycolors.moe/idolInfo"
        }
        value["activities"] = value.get("activities") if isinstance(value.get("activities"), dict) else {}
        value["errors"] = value.get("errors") if isinstance(value.get("errors"), list) else []
        value["version"] = 1
        for metadata in value["activities"].values():
            if not isinstance(metadata, dict):
                continue
            for key in ("label", "unitLabel"):
                text = str(metadata.get(key) or "")
                for source, target in LIBRARY_UNIT_LABEL_REPLACEMENTS.items():
                    text = text.replace(source, target)
                metadata[key] = text
        for metadata in value["cards"].values():
            if not isinstance(metadata, dict):
                continue
            character_id = str(metadata.get("characterId") or "")
            character_name = CHARACTER_ARCHIVE_INFO.get(
                character_id, (str(metadata.get("characterName") or ""), "", ())
            )[0]
            if character_name:
                metadata["characterName"] = character_name
                type_label = "P卡" if metadata.get("cardType") == "Produce" else "S卡"
                title = card_display_title(metadata.get("cardName"))
                if title:
                    metadata["label"] = f"{character_name}{type_label}・{title}"
        return value
    except (OSError, json.JSONDecodeError, ValueError):
        return empty_library_group_metadata()


def write_library_group_metadata(value: dict[str, object]) -> None:
    atomic_write_text(
        LIBRARY_GROUP_METADATA_CACHE,
        json.dumps(value, ensure_ascii=False, indent=2) + "\n",
    )


def cached_card_names_by_id() -> dict[str, str]:
    """Reuse card identities from the old cache without trusting its group key."""
    result: dict[str, str] = {}
    for path in (CARD_IDENTITY_CACHE, LIBRARY_GROUP_METADATA_CACHE):
        if not path.exists():
            continue
        try:
            value = json.loads(path.read_text(encoding="utf-8-sig"))
        except (OSError, json.JSONDecodeError):
            continue
        cards = value.get("cards") if isinstance(value, dict) else None
        if not isinstance(cards, dict):
            continue
        for key, metadata in cards.items():
            if not isinstance(metadata, dict):
                continue
            card_id = str(metadata.get("cardId") or key or "").strip()
            raw_name = str(metadata.get("rawCardName") or metadata.get("cardName") or "").strip()
            if card_id and raw_name:
                result[card_id] = raw_name
    return result


def card_display_title(value: object) -> str:
    text = str(value or "").strip()
    bracket = re.search(r"【[^】]+】", text)
    return bracket.group(0) if bracket else text


def monitor_library_groups() -> tuple[set[str], dict[str, list[str]]]:
    card_groups: set[str] = set()
    activity_groups: dict[str, list[str]] = {}
    for row in (read_monitor_state().get("entries") or {}).values():
        if not isinstance(row, dict):
            continue
        event_type = str(row.get("eventType") or "")
        event_id = str(row.get("eventId") or "")
        if event_type == "produce_events" and re.fullmatch(r"[23]\d{8}", event_id):
            card_groups.add(event_id[:7])
            continue
        match = re.fullmatch(r"4001(\d{3})(\d{2})", event_id)
        if event_type == "game_event_communications" and match:
            activity_groups.setdefault(match.group(1), []).append(event_id)
    for event_ids in activity_groups.values():
        event_ids.sort(key=lambda value: int(value[-2:]))
    return card_groups, activity_groups


def monitor_entry_event_id(key: object, row: object) -> str:
    """Return an event id without assuming how the monitor dictionary is keyed."""
    if isinstance(row, dict):
        event_id = str(row.get("eventId") or "").strip()
        if event_id:
            return event_id
    text = str(key or "").strip()
    return text.rsplit("/", 1)[-1] if "/" in text else text


def monitor_card_id_for_event(event_id: str, entries: dict[str, object] | None = None) -> str:
    """Read the exact page-game card id already correlated with a story group."""
    if not re.fullmatch(r"[23]\d{8}", str(event_id or "")):
        return ""
    source = entries
    if source is None:
        loaded = read_monitor_state().get("entries") or {}
        source = loaded if isinstance(loaded, dict) else {}
    group_prefix = str(event_id)[:7]
    card_ids = {
        str(row.get("cardId") or "").strip()
        for key, row in source.items()
        if isinstance(row, dict)
        and monitor_entry_event_id(key, row).startswith(group_prefix)
        and str(row.get("cardId") or "").strip()
    }
    return next(iter(card_ids)) if len(card_ids) == 1 else ""


def monitor_card_metadata_snapshot(
    entries: dict[str, object],
) -> tuple[dict[str, dict[str, str]], list[dict[str, str]]]:
    """Convert captured official metadata into the two persistent name caches."""
    cards: dict[str, dict[str, str]] = {}
    stories: list[dict[str, str]] = []
    for key, value in entries.items():
        if not isinstance(value, dict):
            continue
        event_type = str(value.get("eventType") or "").strip()
        event_id = monitor_entry_event_id(key, value)
        if event_type != "produce_events" or not re.fullmatch(r"[23]\d{8}", event_id):
            continue
        card_name = str(value.get("cardName") or "").strip()
        story_title = str(value.get("storyTitle") or "").strip()
        card_id = str(value.get("cardId") or "").strip()
        metadata_source = str(value.get("metadataSource") or "").strip()
        # Third-party rows already have their own guarded cache/update path.
        # Import only authoritative page-game captures here, otherwise every
        # rebuild would rewrite older rich card records with monitor fallbacks.
        if metadata_source != "official-game-api":
            continue
        source = "official-game-api"
        if story_title:
            row = {
                "eventType": event_type,
                "eventId": event_id,
                "storyTitle": story_title,
                "source": source or "monitor-metadata",
            }
            if card_name:
                row["cardName"] = card_name
            if card_id:
                row["cardId"] = card_id
            stories.append(row)
        title = card_display_title(card_name)
        if not title:
            continue
        group_prefix = event_id[:7]
        existing = cards.get(group_prefix)
        # Official page-game metadata has priority over a third-party fallback.
        if existing and existing.get("source") == "official-game-api" and source != "official-game-api":
            continue
        character_id = event_id[1:4]
        short_name = CHARACTER_ARCHIVE_INFO.get(character_id, (f"角色{character_id}", "", ()))[0]
        cards[group_prefix] = {
            "cardName": title,
            "rawCardName": card_name,
            "characterId": character_id,
            "characterName": short_name,
            "cardType": "Produce" if event_id.startswith("2") else "Support",
            "cardId": card_id,
            "label": f"{short_name}{'P卡' if event_id.startswith('2') else 'S卡'}・{title}",
            "source": source or "monitor-metadata",
        }
    return cards, stories


def card_metadata_from_idol_info(
    character_id: str,
    idol_info: object,
    wanted_groups: set[str] | None = None,
    detail_loader: object | None = None,
    known_names_by_card_id: dict[str, str] | None = None,
) -> dict[str, dict[str, str]]:
    cards = idol_info.get("cardLists") if isinstance(idol_info, dict) else None
    if not isinstance(cards, list) or not callable(detail_loader):
        return {}
    result: dict[str, dict[str, str]] = {}
    short_name = CHARACTER_ARCHIVE_INFO.get(character_id, (f"角色{character_id}", "", ()))[0]
    wanted_first_digits = {group[0] for group in wanted_groups or ()}
    for card in cards:
        if not isinstance(card, dict):
            continue
        raw_type = str(card.get("cardType") or "")
        produce = raw_type.startswith("P_")
        support = raw_type.startswith("S_")
        if not produce and not support:
            continue
        first_digit = "2" if produce else "3"
        if wanted_first_digits and first_digit not in wanted_first_digits:
            continue
        card_uuid = str(card.get("cardUuid") or "").strip()
        if not card_uuid:
            continue
        endpoint = "pCardInfo" if produce else "sCardInfo"
        event_field = "cardIdolEvents" if produce else "cardSupportEvents"
        try:
            detail = detail_loader(endpoint, card_uuid)
        except Exception:
            continue
        if not isinstance(detail, dict):
            continue
        raw_events = detail.get(event_field)
        if not isinstance(raw_events, list):
            continue
        card_id = str(detail.get("enzaId") or card.get("enzaId") or "").strip()
        raw_name = str(
            (known_names_by_card_id or {}).get(card_id)
            or detail.get("cardName") or card.get("cardName") or ""
        ).strip()
        title = card_display_title(raw_name)
        if not title:
            continue
        for event in raw_events:
            if not isinstance(event, dict):
                continue
            event_id = str(event.get("eventId") or "").strip()
            if not re.fullmatch(r"[23]\d{8}", event_id) or event_id[1:4] != character_id:
                continue
            group_prefix = event_id[:7]
            if wanted_groups is not None and group_prefix not in wanted_groups:
                continue
            result[group_prefix] = {
                "cardName": title,
                "rawCardName": raw_name,
                "characterId": character_id,
                "characterName": short_name,
                "cardType": "Produce" if produce else "Support",
                "cardId": card_id,
                "cardRarity": raw_type,
                "label": f"{short_name}{'P卡' if produce else 'S卡'}・{title}",
                "source": "shinycolors.moe/card-event-id",
            }
    return result


def build_card_library_metadata(card_groups: set[str]) -> tuple[dict[str, dict[str, str]], list[str]]:
    character_ids = sorted({group[1:4] for group in card_groups})
    result: dict[str, dict[str, str]] = {}
    errors: list[str] = []
    known_names = cached_card_names_by_id()

    def fetch_character(character_id: str) -> tuple[str, object]:
        value = request_public_json(
            f"{DATASITE_API_ROOT}/info/idolInfo?idolId={int(character_id)}"
        )
        return character_id, value

    idol_infos: dict[str, object] = {}
    with ThreadPoolExecutor(max_workers=6, thread_name_prefix="card-library") as executor:
        futures = {executor.submit(fetch_character, value): value for value in character_ids}
        for future in as_completed(futures):
            character_id = futures[future]
            try:
                _, idol_info = future.result()
                idol_infos[character_id] = idol_info
            except Exception as error:
                errors.append(f"角色 {character_id} 卡片资料获取失败：{error}")

    def fetch_card_detail(character_id: str, card: dict[str, object]) -> dict[str, dict[str, str]]:
        produce = str(card.get("cardType") or "").startswith("P_")
        endpoint = "pCardInfo" if produce else "sCardInfo"
        card_uuid = str(card.get("cardUuid") or "").strip()
        detail = request_public_json(
            f"{DATASITE_API_ROOT}/info/{endpoint}?cardId={quote(card_uuid, safe='')}"
        )
        return card_metadata_from_idol_info(
            character_id, {"cardLists": [card]}, card_groups,
            lambda _endpoint, _uuid: detail, known_names,
        )

    card_tasks: list[tuple[str, dict[str, object]]] = []
    for character_id, idol_info in idol_infos.items():
        cards = idol_info.get("cardLists") if isinstance(idol_info, dict) else None
        if not isinstance(cards, list):
            continue
        wanted_digits = {group[0] for group in card_groups if group[1:4] == character_id}
        for card in cards:
            if not isinstance(card, dict) or not str(card.get("cardUuid") or "").strip():
                continue
            raw_type = str(card.get("cardType") or "")
            if (raw_type.startswith("P_") and "2" in wanted_digits) or (
                raw_type.startswith("S_") and "3" in wanted_digits
            ):
                card_tasks.append((character_id, card))

    with ThreadPoolExecutor(max_workers=12, thread_name_prefix="card-detail") as executor:
        futures = {
            executor.submit(fetch_card_detail, character_id, card): (character_id, card)
            for character_id, card in card_tasks
        }
        detail_error_count = 0
        for future in as_completed(futures):
            try:
                result.update(future.result())
            except Exception:
                detail_error_count += 1
        if detail_error_count:
            errors.append(f"{detail_error_count} 张卡的详情接口暂时不可用")
    missing = sorted(card_groups - set(result))
    if missing:
        errors.append(f"仍有 {len(missing)} 张卡尚无资料站卡名：{', '.join(missing[:20])}")
    return result, errors


def build_activity_library_metadata(
    activity_groups: dict[str, list[str]],
) -> tuple[dict[str, dict[str, str]], list[str]]:
    result: dict[str, dict[str, str]] = {}
    errors: list[str] = []

    def scan_group(sequence: str, event_ids: list[str]) -> tuple[str, str]:
        tracks = [
            track
            for event_id in event_ids
            for track in fetch_scenario_tracks("game_event_communications", event_id)
        ]
        return sequence, activity_unit_label(tracks)

    with ThreadPoolExecutor(max_workers=8, thread_name_prefix="activity-library") as executor:
        futures = {
            executor.submit(scan_group, sequence, event_ids): sequence
            for sequence, event_ids in activity_groups.items()
        }
        for future in as_completed(futures):
            sequence = futures[future]
            try:
                _, unit_label = future.result()
                number = str(int(sequence))
                label = f"第{number}次组活{f'-{unit_label}' if unit_label else ''}"
                result[sequence] = {
                    "label": label,
                    "unitLabel": unit_label,
                    "source": "scenario-speaker-scan",
                }
            except Exception as error:
                errors.append(f"第 {int(sequence)} 次活动扫描失败：{error}")
    return result, errors


def rebuild_scenario_library_metadata() -> dict[str, object]:
    card_groups, activity_groups = monitor_library_groups()
    previous = read_library_group_metadata()
    previous_cards = previous.get("cards") if isinstance(previous.get("cards"), dict) else {}
    previous_activities = previous.get("activities") if isinstance(previous.get("activities"), dict) else {}
    monitor_state = read_monitor_state()
    monitor_entries = monitor_state.get("entries") or {}
    if not isinstance(monitor_entries, dict):
        monitor_entries = {}
    monitor_cards, monitor_stories = monitor_card_metadata_snapshot(monitor_entries)
    if monitor_stories:
        store_scenario_metadata(monitor_stories)
    missing_card_groups = card_groups - set(previous_cards) - set(monitor_cards)
    missing_activity_groups = {
        key: value for key, value in activity_groups.items()
        if key not in previous_activities
    }
    cards, card_errors = build_card_library_metadata(missing_card_groups)
    activities, activity_errors = build_activity_library_metadata(missing_activity_groups)
    # A temporary network failure must not erase names found by an earlier scan.
    merged_cards = dict(previous_cards)
    merged_cards.update(cards)
    # Captured official page-game metadata is authoritative and must be usable
    # by the same "补全库名称" action without requiring another card-page visit.
    merged_cards.update(monitor_cards)
    merged_activities = dict(previous_activities)
    merged_activities.update(activities)
    title_errors: list[str] = []
    try:
        refresh_scenario_title_metadata()
    except Exception as error:
        title_errors.append(f"逐话标题获取失败：{error}")
    # Card names and individual commu titles do not always arrive together.
    # A card group that is already named must therefore still be queried when
    # one of its known stories has no title.  Query one representative story;
    # the DataSite detail response contains every commu belonging to the card.
    title_cache = read_scenario_metadata_cache()
    card_groups_by_recency = sorted(
        card_groups,
        key=lambda group_prefix: max(
            (
                str(metadata.get("firstDetectedAt") or metadata.get("updateDetectedAt") or "")
                for key, metadata in monitor_entries.items()
                if isinstance(metadata, dict)
                and monitor_entry_event_id(key, metadata).startswith(group_prefix)
            ),
            default="",
        ),
        reverse=True,
    )
    missing_title_representatives = [
        next(
            (
                event_id for event_id in sorted(
                    monitor_entry_event_id(key, metadata)
                    for key, metadata in monitor_entries.items()
                    if isinstance(metadata, dict)
                    and monitor_entry_event_id(key, metadata).startswith(group_prefix)
                )
                if not str(
                    (title_cache.get(f"produce_events/{event_id}") or {}).get("storyTitle") or ""
                ).strip()
            ),
            "",
        )
        for group_prefix in card_groups_by_recency
    ]
    missing_title_representatives = [
        event_id for event_id in missing_title_representatives if event_id
    ][:12]
    if missing_title_representatives:
        with ThreadPoolExecutor(max_workers=4, thread_name_prefix="card-story-title") as executor:
            futures = {
                executor.submit(
                    fetch_card_detail_metadata,
                    event_id,
                    monitor_card_id_for_event(event_id, monitor_entries),
                ): event_id
                for event_id in missing_title_representatives
            }
            for future in as_completed(futures):
                event_id = futures[future]
                try:
                    future.result()
                except Exception as error:
                    title_errors.append(f"卡剧情 {event_id} 标题获取失败：{error}")
    value = {
        "version": 1,
        "generatedAt": utc_now(),
        "cards": merged_cards,
        "activities": merged_activities,
        "errors": card_errors + activity_errors + title_errors,
        "stats": {
            "knownCardGroups": len(card_groups),
            "namedCardGroups": len(set(card_groups) & set(merged_cards)),
            "knownActivityGroups": len(activity_groups),
            "namedActivityGroups": len(set(activity_groups) & set(merged_activities)),
        },
    }
    with LIBRARY_METADATA_LOCK:
        # An official observation can arrive while the remote rebuild is running.
        # Merge that newer snapshot instead of overwriting it with the old one.
        current = read_library_group_metadata()
        for field in ("cards", "activities"):
            for key, row in current.get(field, {}).items():
                if key not in value[field] or row.get("source") == "official-game-api":
                    value[field][key] = row
        value["stats"]["namedCardGroups"] = len(card_groups & set(value["cards"]))
        value["stats"]["namedActivityGroups"] = len(set(activity_groups) & set(value["activities"]))
        write_library_group_metadata(value)
    return value


def persist_card_library_metadata(
    event_id: str,
    raw_card_name: object,
    card_id: object = "",
    source: str = "scenario-event-metadata",
) -> None:
    if not re.fullmatch(r"[23]\d{8}", event_id):
        return
    title = card_display_title(raw_card_name)
    if not title:
        return
    group_prefix = event_id[:7]
    character_id = event_id[1:4]
    short_name = CHARACTER_ARCHIVE_INFO.get(character_id, (f"角色{character_id}", "", ()))[0]
    type_label = "P卡" if event_id.startswith("2") else "S卡"
    with LIBRARY_METADATA_LOCK:
        value = read_library_group_metadata()
        cards = value.setdefault("cards", {})
        if not isinstance(cards, dict):
            cards = value["cards"] = {}
        existing = cards.get(group_prefix)
        if (
            isinstance(existing, dict)
            and str(existing.get("source") or "") == "official-game-api"
            and source != "official-game-api"
        ):
            return
        cards[group_prefix] = {
            "cardName": title,
            "rawCardName": str(raw_card_name or "").strip(),
            "characterId": character_id,
            "characterName": short_name,
            "cardType": "Produce" if event_id.startswith("2") else "Support",
            "cardId": str(card_id or "").strip(),
            "label": f"{short_name}{type_label}・{title}",
            "source": source,
        }
        value["generatedAt"] = utc_now()
        write_library_group_metadata(value)
        safe_card_id = str(card_id or "").strip()
        if safe_card_id:
            identities: dict[str, object] = {"version": 1, "cards": {}}
            if CARD_IDENTITY_CACHE.exists():
                try:
                    loaded = json.loads(CARD_IDENTITY_CACHE.read_text(encoding="utf-8-sig"))
                    if isinstance(loaded, dict):
                        identities = loaded
                except (OSError, json.JSONDecodeError):
                    pass
            identity_cards = identities.get("cards")
            if not isinstance(identity_cards, dict):
                identity_cards = identities["cards"] = {}
            identity_cards[safe_card_id] = {
                "cardId": safe_card_id,
                "rawCardName": str(raw_card_name or "").strip(),
            }
            atomic_write_text(
                CARD_IDENTITY_CACHE,
                json.dumps(identities, ensure_ascii=False, indent=2) + "\n",
            )


def persist_activity_library_metadata(event_id: str, label: str) -> None:
    match = re.fullmatch(r"4001(\d{3})\d{2}", event_id)
    if not match or not label:
        return
    sequence = match.group(1)
    unit_label = label.split("-", 1)[1] if "-" in label else ""
    with LIBRARY_METADATA_LOCK:
        value = read_library_group_metadata()
        activities = value.setdefault("activities", {})
        if not isinstance(activities, dict):
            activities = value["activities"] = {}
        activities[sequence] = {
            "label": label,
            "unitLabel": unit_label,
            "source": "scenario-speaker-scan",
        }
        value["generatedAt"] = utc_now()
        write_library_group_metadata(value)


def read_scenario_metadata_cache() -> dict[str, dict[str, str]]:
    if not SCENARIO_METADATA_CACHE.exists():
        return {}
    try:
        value = json.loads(SCENARIO_METADATA_CACHE.read_text(encoding="utf-8-sig"))
        entries = value.get("entries") if isinstance(value, dict) else None
        return entries if isinstance(entries, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def public_scenario_library_labels(value: dict[str, object] | None = None) -> dict[str, object]:
    """Attach locally known per-story titles to the lightweight library labels."""
    source = value if isinstance(value, dict) else read_library_group_metadata()
    result = dict(source)
    stories: dict[str, dict[str, str]] = {}
    for key, metadata in read_scenario_metadata_cache().items():
        if not isinstance(metadata, dict):
            continue
        title = str(metadata.get("storyTitle") or "").strip()
        if not title:
            continue
        stories[str(key)] = {
            "storyTitle": title,
            "source": str(metadata.get("source") or "local-title-cache").strip(),
        }

    # Very new resources may already have an official title in the listener
    # state before the persistent title cache has been updated.
    for key, metadata in (read_monitor_state().get("entries") or {}).items():
        if not isinstance(metadata, dict):
            continue
        event_type = str(metadata.get("eventType") or "").strip()
        event_id = monitor_entry_event_id(key, metadata)
        story_key = f"{event_type}/{event_id}" if event_type and event_id else str(key)
        if story_key in stories:
            continue
        title = str(metadata.get("storyTitle") or "").strip()
        if title:
            stories[story_key] = {
                "storyTitle": title,
                "source": str(metadata.get("metadataSource") or "official-game-api"),
            }

    result["stories"] = stories
    stats = dict(result.get("stats") or {})
    stats["namedStories"] = len(stories)
    result["stats"] = stats
    return result


def store_scenario_metadata(rows: list[dict[str, object]]) -> None:
    cleaned: list[dict[str, str]] = []
    for value in rows:
        if not isinstance(value, dict):
            continue
        event_type = str(value.get("eventType") or "").strip()
        event_id = str(value.get("eventId") or "").strip()
        if not SAFE_KEY.fullmatch(event_type) or not SAFE_KEY.fullmatch(event_id):
            continue
        row = {"eventType": event_type, "eventId": event_id}
        for key in ("storyTitle", "cardName", "cardId", "source"):
            text = str(value.get(key) or "").strip()
            if text:
                row[key] = text[:500]
        if row.get("storyTitle"):
            cleaned.append(row)
    if not cleaned:
        return
    with SCENARIO_METADATA_LOCK:
        entries = read_scenario_metadata_cache()
        for row in cleaned:
            key = f"{row['eventType']}/{row['eventId']}"
            existing = entries.get(key)
            if (
                isinstance(existing, dict)
                and str(existing.get("source") or "") == "official-game-api"
                and str(row.get("source") or "") != "official-game-api"
            ):
                continue
            entries[key] = row
        atomic_write_text(
            SCENARIO_METADATA_CACHE,
            json.dumps({"version": 1, "entries": entries}, ensure_ascii=False, indent=2) + "\n",
        )


def refresh_scenario_title_metadata() -> int:
    """Merge SC-VIEWER's public catalogue titles into the local title cache."""
    payload = request_public_json(SC_VIEWER_NAME_URL, max_bytes=16 * 1024 * 1024)
    stack: list[object] = [payload]
    rows: list[dict[str, str]] = []
    seen: set[str] = set()
    while stack:
        value = stack.pop()
        if isinstance(value, list):
            stack.extend(value)
            continue
        if not isinstance(value, dict):
            continue
        path = str(value.get("jsonPath") or "").strip().lstrip("/")
        title = str(value.get("title") or "").strip()
        match = re.fullmatch(r"([^/]+)/([^/]+)\.json", path)
        if match and title:
            event_type, event_id = match.groups()
            key = f"{event_type}/{event_id}"
            if key not in seen and SAFE_KEY.fullmatch(event_type) and SAFE_KEY.fullmatch(event_id):
                seen.add(key)
                rows.append({
                    "eventType": event_type,
                    "eventId": event_id,
                    "storyTitle": title,
                    "source": "sc-viewer.top/name",
                })
        stack.extend(value.values())
    store_scenario_metadata(rows)
    return len(rows)


def monitor_scenario_metadata(event_type: str, event_id: str) -> dict[str, str] | None:
    # Keep this lookup independent from the optional listener code so portable
    # builds can omit the monitor section without breaking CSV naming.
    monitor_state = PROJECT_ROOT / "monitor" / "game-update-state.json"
    if not monitor_state.exists():
        return None
    try:
        state = json.loads(monitor_state.read_text(encoding="utf-8-sig"))
        row = (state.get("entries") or {}).get(f"{event_type}/{event_id}")
        if isinstance(row, dict) and str(row.get("storyTitle") or "").strip():
            return {
                "eventType": event_type,
                "eventId": event_id,
                "storyTitle": str(row.get("storyTitle") or "").strip(),
                "cardName": str(row.get("cardName") or "").strip(),
                "cardId": str(row.get("cardId") or "").strip(),
                "source": "official-game-api",
            }
    except (OSError, json.JSONDecodeError):
        pass
    return None


def fetch_card_detail_metadata(event_id: str, exact_card_id: str = "") -> list[dict[str, str]]:
    match = re.fullmatch(r"([23])(\d{3})(\d{3})(\d{2})", event_id)
    if not match:
        return []
    card_kind, character_id, card_sequence, _ = match.groups()
    produce = card_kind == "2"
    idol_info = request_public_json(
        f"{DATASITE_API_ROOT}/info/idolInfo?idolId={int(character_id)}"
    )
    cards = idol_info.get("cardLists") if isinstance(idol_info, dict) else None
    if not isinstance(cards, list):
        return []
    prefix = "P_" if produce else "S_"
    excluded = {"P_R"} if produce else {"S_N", "S_R"}
    candidates = [
        card for card in cards
        if isinstance(card, dict)
        and str(card.get("cardType") or "").startswith(prefix)
        and str(card.get("cardType") or "") not in excluded
        and str(card.get("cardUuid") or "")
    ]
    exact_card_id = str(exact_card_id or monitor_card_id_for_event(event_id)).strip()
    if exact_card_id:
        # Resource correlation gives us the page game's real card id. Never
        # replace that evidence with the old "Nth card" guess: when a mirror
        # has not indexed the card yet, leave it pending for official metadata.
        candidates = [
            card for card in candidates
            if str(card.get("enzaId") or "").strip() == exact_card_id
        ]
        if not candidates:
            return []
    candidates.sort(key=lambda card: (
        str(card.get("releaseDate") or ""), int(card.get("cardIndex") or 0)
    ))
    if not exact_card_id:
        wanted_index = max(0, int(card_sequence) - 1)
        candidate_positions = {id(card): index for index, card in enumerate(candidates)}
        candidates.sort(key=lambda card: (
            abs(candidate_positions.get(id(card), 9999) - wanted_index),
            -int(card.get("cardIndex") or 0),
        ))

    endpoint = "pCardInfo" if produce else "sCardInfo"
    event_field = "cardIdolEvents" if produce else "cardSupportEvents"

    def fetch_one(card: dict[str, object]) -> tuple[dict[str, object], object]:
        uuid = quote(str(card.get("cardUuid") or ""), safe="")
        detail = request_public_json(f"{DATASITE_API_ROOT}/info/{endpoint}?cardId={uuid}")
        return card, detail

    found: list[dict[str, str]] = []
    executor = ThreadPoolExecutor(max_workers=6, thread_name_prefix="scenario-metadata")
    futures = [executor.submit(fetch_one, card) for card in candidates]
    try:
        for future in as_completed(futures):
            try:
                card, detail = future.result()
            except Exception:
                continue
            if not isinstance(detail, dict):
                continue
            events = detail.get(event_field)
            if not isinstance(events, list):
                continue
            card_name = str(detail.get("cardName") or card.get("cardName") or "").strip()
            card_id = str(detail.get("enzaId") or card.get("enzaId") or "").strip()
            rows = []
            for item in events:
                if not isinstance(item, dict):
                    continue
                item_id = str(item.get("eventId") or "").strip()
                # DataSite currently exposes card commu titles as eventName.
                # Older cached payloads and a few API variants used eventTitle,
                # so accept both without weakening the exact event-id match.
                title = str(item.get("eventTitle") or item.get("eventName") or "").strip()
                if not item_id or not title:
                    continue
                rows.append({
                    "eventType": "produce_events",
                    "eventId": item_id,
                    "storyTitle": title,
                    "cardName": card_name,
                    "cardId": card_id,
                    "source": "shinycolors.moe",
                })
            if rows:
                store_scenario_metadata(rows)
                first = rows[0]
                persist_card_library_metadata(
                    first.get("eventId", ""), first.get("cardName", ""),
                    first.get("cardId", ""), "shinycolors.moe/card-event-id",
                )
            if any(row["eventId"] == event_id for row in rows):
                found = rows
                break
    finally:
        for future in futures:
            future.cancel()
        executor.shutdown(wait=False, cancel_futures=True)
    return found


def datasite_recent_card_rows(card: dict[str, object]) -> list[dict[str, str]]:
    card_type = str(card.get("cardType") or "")
    produce = card_type.startswith("P_")
    if not produce and not card_type.startswith("S_"):
        return []
    card_uuid = str(card.get("cardUuid") or "").strip()
    card_id = str(card.get("enzaId") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9-]{1,80}", card_uuid) or not re.fullmatch(r"[0-9]{10}", card_id):
        raise ValueError("公开更新列表中的卡片标识无效")
    endpoint = "pCardInfo" if produce else "sCardInfo"
    event_field = "cardIdolEvents" if produce else "cardSupportEvents"
    detail = request_public_json(
        f"{DATASITE_API_ROOT}/info/{endpoint}?cardId={quote(card_uuid, safe='')}",
        max_bytes=2 * 1024 * 1024,
    )
    if (not isinstance(detail, dict) or str(detail.get("enzaId") or "") != card_id
            or str(detail.get("cardUuid") or card_uuid) != card_uuid
            or str(detail.get("cardType") or card_type) != card_type):
        raise ValueError("公开卡片详情与更新列表的卡片身份不一致")
    raw_events = detail.get(event_field)
    if not isinstance(raw_events, list):
        raise ValueError("公开卡片详情缺少剧情列表")
    if len(raw_events) > MAX_CATALOG_EVENTS_PER_CARD:
        raise ValueError("公开卡片详情的剧情数超出上限")
    raw_card_name = str(detail.get("cardName") or card.get("cardName") or "").strip()
    character_id = str(card.get("idolId") or "").zfill(3)
    character_name = CHARACTER_ARCHIVE_INFO.get(character_id, (f"角色{character_id}", "", ()))[0]
    rows: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in raw_events:
        if not isinstance(item, dict):
            continue
        event_id = str(item.get("eventId") or "").strip()
        story_title = str(item.get("eventTitle") or item.get("eventName") or "").strip()
        if (not re.fullmatch(r"[23][0-9]{8}", event_id) or event_id in seen
                or event_id[0] != ("2" if produce else "3") or event_id[1:4] != character_id
                or str(item.get("enzaId") or card_id) != card_id):
            continue
        seen.add(event_id)
        row = {
            "eventType": "produce_events",
            "eventId": event_id,
            "characterId": character_id,
            "characterName": character_name,
            "cardType": "Produce" if produce else "Support",
            "cardId": card_id,
            "cardName": raw_card_name,
            "cardRarity": card_type,
            "metadataStatus": "available" if raw_card_name and story_title else "partial",
            "cardNameStatus": "available" if raw_card_name else "pending",
            "storyTitleStatus": "available" if story_title else "pending",
            "metadataSource": "shinycolors.moe",
            "catalogReleaseDate": str(card.get("releaseDate") or "")[:10],
        }
        if story_title:
            row["storyTitle"] = story_title
        rows.append(row)
    if raw_events and not rows:
        raise ValueError("公开卡片详情未提供可核对的剧情 ID")
    return rows


def local_card_resource_path(kind: str, card_id: str) -> str:
    return {
        "produce-still": f"images/content/idols/card/{card_id}.jpg",
        "support-still": f"images/content/support_idols/card/{card_id}.jpg",
        "produce-movie": f"movies/idols/card/{card_id}.mp4",
        "produce-costume-movie": f"movies/idols/card_costume/{card_id}.mp4",
    }[kind]


def sync_datasite_card_resources(card_type: str, card_id: str) -> dict[str, str]:
    produce = card_type == "Produce"
    static_kind = "produce-still" if produce else "support-still"
    result = {
        "staticCardPath": local_card_resource_path(static_kind, card_id),
        "dynamicCardPath": local_card_resource_path("produce-movie", card_id) if produce else "",
        "staticCardMirrorStatus": "missing",
        "dynamicCardMirrorStatus": "pending" if produce else "not-applicable",
        "staticCardSyncStatus": "failed",
        "dynamicCardSyncStatus": "pending" if produce else "not-applicable",
    }

    def sync_one(kind: str, mirror_key: str, sync_key: str, saved_key: str) -> None:
        destination = validated_asset_path(local_card_resource_path(kind, card_id))
        if destination.is_file() and destination.stat().st_size >= 512:
            result[mirror_key] = "available"
            result[sync_key] = "synced"
            result[saved_key] = str(destination.relative_to(PROJECT_ROOT)).replace("\\", "/")
            return
        try:
            saved = fetch_community_card_resource(kind, card_id)
            result[mirror_key] = "available"
            result[sync_key] = "synced"
            result[saved_key] = str(saved.get("saved") or "")
        except Exception:
            result[mirror_key] = "missing"
            result[sync_key] = "failed"

    sync_one(static_kind, "staticCardMirrorStatus", "staticCardSyncStatus", "staticCardSaved")
    return result


def sync_correlated_static_resources(correlations: dict[str, str]) -> None:
    """Cache only small still images after a unique official delta match."""
    for card_id in sorted(set(correlations.values())):
        with MONITOR_STATE_LOCK:
            state = read_monitor_state()
            resource = next((
                value for value in (state.get("cardResources") or {}).values()
                if isinstance(value, dict) and str(value.get("cardId") or "") == card_id
            ), None)
        if not isinstance(resource, dict):
            continue
        card_type = str(resource.get("cardType") or "")
        kind = "produce-still" if card_type == "Produce" else "support-still"
        synced = sync_datasite_card_resources(card_type, card_id)
        if str(synced.get("staticCardSyncStatus") or "") != "synced":
            try:
                request_official_card_resource(kind, card_id)
            except Exception:
                pass
        with MONITOR_STATE_LOCK:
            state = read_monitor_state()
            resource_key = f"{card_type}/{card_id}"
            current = (state.get("cardResources") or {}).get(resource_key)
            if isinstance(current, dict):
                current.update(synced)
            for row in (state.get("entries") or {}).values():
                if isinstance(row, dict) and str(row.get("cardId") or "") == card_id:
                    row.update(synced)
            write_monitor_state(state)


def maybe_start_correlated_static_sync(correlations: dict[str, str]) -> bool:
    if not correlations or MONITOR_STATE.parent.resolve() != MONITOR_ROOT.resolve():
        return False
    Thread(target=sync_correlated_static_resources, args=(dict(correlations),), daemon=True).start()
    return True


def apply_monitor_datasite_enrichment(rows: list[dict[str, str]], status: dict[str, object]) -> None:
    observed_at = utc_now()
    with MONITOR_STATE_LOCK:
        state = read_monitor_state()
        entries = state.setdefault("entries", {})
        metadata = state.setdefault("metadata", {})
        new_candidates = 0
        for value in rows:
            row = validate_monitor_row(value)
            key = row["key"]
            old_metadata = metadata.get(key, {})
            old_entry = entries.get(key, {})
            official = next((data for data in (old_metadata, old_entry)
                             if data.get("metadataSource") == "official-game-api"), None)
            if official:
                for name in (
                    "cardName", "storyTitle", "cardId", "cardType", "cardRarity",
                    "characterId", "characterName", "characterNameJp",
                ):
                    if str(official.get(name) or "").strip():
                        row[name] = official[name]
                row["metadataSource"] = "official-game-api"
            # Store labels only. Never import third-party implementation/path
            # flags from older enrichment state over an official observation.
            metadata[key] = {**old_metadata, **row, "updatedAt": observed_at}
            if key not in entries:
                release_date = str(value.get("catalogReleaseDate") or "")
                try:
                    age_days = (datetime.fromisoformat(observed_at).date()
                                - datetime.strptime(release_date, "%Y-%m-%d").date()).days
                except ValueError:
                    continue
                # An old card edited recently is not a new release. Missing
                # dates may enrich known rows, but cannot establish recency.
                if (not -30 <= age_days <= 30 or not row.get("cardId")
                        or row.get("metadataSource") not in {"shinycolors.moe", "official-game-api"}):
                    continue
                entries[key] = {
                    **row, "discoverySource": "shinycolors.moe", "catalogReleaseDate": release_date,
                    "officialScenarioConfirmed": False, "scenarioStatus": "unconfirmed",
                    "pageImplementationStatus": "pending", "firstSeenAt": observed_at,
                    "updateDetectedAt": observed_at, "unread": True, "updateKind": "catalog-candidate",
                    "implementationChanges": "公开卡表候选，待页游确认",
                }
                new_candidates += 1
                continue
            # Updating labels never moves an existing log date or unread flag.
            entries[key] = {**old_entry, **row}
        state["lastEnrichmentAt"] = observed_at
        state["enrichmentStatus"] = {**status, "newCandidates": new_candidates}
        write_monitor_state(state)


def monitor_datasite_enrichment_worker() -> None:
    global MONITOR_ENRICHMENT_RUNNING
    try:
        recent = request_public_json(f"{DATASITE_API_ROOT}/info/recentUpdate", max_bytes=512 * 1024)
        if not isinstance(recent, list):
            raise ValueError("公开更新列表不是预期的列表")
        cards = []
        seen_cards: set[str] = set()
        errors: list[str] = []
        for card in recent:
            if not isinstance(card, dict) or not str(card.get("cardType") or "").startswith(("P_", "S_")):
                continue
            card_uuid = str(card.get("cardUuid") or "")
            if not card_uuid or card_uuid in seen_cards:
                continue
            seen_cards.add(card_uuid)
            if len(cards) < MAX_CATALOG_CARDS:
                cards.append(card)
        if not cards:
            raise ValueError("公开更新列表为空或没有可核对的卡片")
        if len(seen_cards) > len(cards):
            errors.append(f"本次只核对前 {len(cards)} 张，另有 {len(seen_cards) - len(cards)} 张未核对")
        rows: list[dict[str, str]] = []
        successes = 0

        def fetch_one(card: dict[str, object]) -> list[dict[str, str]]:
            # The periodic monitor is metadata-only. Card images and movies can
            # be hundreds of megabytes and are requested separately when a
            # scenario that actually uses them is opened in the workshop.
            return datasite_recent_card_rows(card)

        with ThreadPoolExecutor(max_workers=4, thread_name_prefix="monitor-datasite") as executor:
            futures = [executor.submit(fetch_one, card) for card in cards]
            for future in as_completed(futures):
                try:
                    rows.extend(future.result())
                    successes += 1
                except Exception as error:
                    errors.append(str(error)[:300])
        # Never pick an identity by network-completion order if inconsistent
        # details list a single event under different cards.
        unique_rows = {}
        conflicts = set()
        for row in rows:
            event_id = row["eventId"]
            if event_id in unique_rows and unique_rows[event_id]["cardId"] != row["cardId"]:
                conflicts.add(event_id)
            unique_rows[event_id] = row
        if conflicts:
            errors.append("公开详情的剧情与卡片关联存在冲突")
        rows = [row for key, row in sorted(unique_rows.items()) if key not in conflicts]
        if rows:
            store_scenario_metadata([{**row, "source": "shinycolors.moe"} for row in rows])
            for row in {row["eventId"][:7]: row for row in rows}.values():
                persist_card_library_metadata(
                    row.get("eventId", ""), row.get("cardName", ""),
                    row.get("cardId", ""), "shinycolors.moe/card-event-id",
                )
        apply_monitor_datasite_enrichment(rows, {
            "state": ("partial" if successes else "error") if errors else "complete",
            "message": "未能核对公开卡片详情" if errors and not successes else "",
            "checkedCards": len(cards),
            "updatedStories": len(rows),
            "errors": errors[:10],
            "reportedAt": utc_now(),
        })
    except Exception as error:
        apply_monitor_datasite_enrichment([], {
            "state": "error",
            "message": str(error)[:500],
            "reportedAt": utc_now(),
        })
    finally:
        with MONITOR_ENRICHMENT_LOCK:
            MONITOR_ENRICHMENT_RUNNING = False


def maybe_start_monitor_enrichment(force: bool = False) -> bool:
    global MONITOR_ENRICHMENT_RUNNING
    # Unit tests replace the state path with a temporary file; never start a
    # real network poll against that isolated state.
    if MONITOR_STATE.parent.resolve() != MONITOR_ROOT.resolve():
        return False
    if not force:
        last_text = str(read_monitor_state().get("lastEnrichmentAt") or "")
        try:
            last_time = datetime.fromisoformat(last_text.replace("Z", "+00:00")).timestamp()
        except ValueError:
            last_time = 0
        if time.time() - last_time < 10 * 60:
            return False
    with MONITOR_ENRICHMENT_LOCK:
        if MONITOR_ENRICHMENT_RUNNING:
            return False
        MONITOR_ENRICHMENT_RUNNING = True
    try:
        Thread(target=monitor_datasite_enrichment_worker, daemon=True).start()
    except RuntimeError:
        with MONITOR_ENRICHMENT_LOCK:
            MONITOR_ENRICHMENT_RUNNING = False
        raise
    return True


def story_path_index() -> dict[str, str]:
    global STORY_PATH_INDEX
    if STORY_PATH_INDEX is not None:
        return STORY_PATH_INDEX
    index: dict[str, str] = {}
    try:
        rows = request_public_json(STORY_PATH_URL, max_bytes=48 * 1024 * 1024)
        if isinstance(rows, list):
            for value in rows:
                if not isinstance(value, list) or len(value) < 2:
                    continue
                source, csv_path = str(value[0] or ""), str(value[1] or "")
                match = re.fullmatch(r"([^/]+)/([^/]+)\.json", source.lstrip("/"))
                if match and csv_path:
                    index[f"{match.group(1)}/{match.group(2)}"] = csv_path
    except Exception:
        index = {}
    STORY_PATH_INDEX = index
    return index


def title_from_story_path(event_type: str, event_id: str) -> str:
    csv_path = story_path_index().get(f"{event_type}/{event_id}", "")
    stem = PurePosixPath(csv_path).stem.strip()
    if not stem:
        return ""
    if event_type == "game_event_communications":
        stem = re.sub(
            r"^(?:序章|終章|终章|オープニング|エンディング|第\s*[0-9一二三四五六]+\s*[話话])\s*[-_.：:]?\s*",
            "", stem,
        ).strip()
    elif event_type == "produce_events":
        stem = re.sub(r"^(?:TE|True\s*End|\d{1,2})\s*[.．、_-]\s*", "", stem, flags=re.I).strip()
    if not stem or stem == event_id or stem.lower().startswith(("produce_events_", "game_event_communications_")):
        return ""
    return stem


def resolve_scenario_metadata(event_type: object, event_id: object) -> dict[str, str]:
    safe_type = validate_key(event_type, "eventType")
    safe_id = validate_key(event_id, "eventId")
    key = f"{safe_type}/{safe_id}"
    cached = read_scenario_metadata_cache().get(key)
    if isinstance(cached, dict) and str(cached.get("storyTitle") or "").strip():
        if safe_type == "produce_events":
            persist_card_library_metadata(
                safe_id, cached.get("cardName"), cached.get("cardId", "")
            )
        return {str(name): str(value) for name, value in cached.items()}

    monitored = monitor_scenario_metadata(safe_type, safe_id)
    if monitored:
        store_scenario_metadata([monitored])
        if safe_type == "produce_events":
            persist_card_library_metadata(
                safe_id, monitored.get("cardName"), monitored.get("cardId", "")
            )
        return monitored

    if safe_type == "produce_events" and re.fullmatch(r"[23]\d{8}", safe_id):
        try:
            rows = fetch_card_detail_metadata(safe_id)
            hit = next((row for row in rows if row.get("eventId") == safe_id), None)
            if hit:
                persist_card_library_metadata(
                    safe_id, hit.get("cardName"), hit.get("cardId", ""),
                    "shinycolors.moe/card-event-id",
                )
                return hit
        except Exception:
            pass

    title = title_from_story_path(safe_type, safe_id)
    if title:
        row = {
            "eventType": safe_type,
            "eventId": safe_id,
            "storyTitle": title,
            "source": "biuuu/ShinyColors story-path",
        }
        store_scenario_metadata([row])
        return row
    return {"eventType": safe_type, "eventId": safe_id, "storyTitle": "", "source": "fallback"}


def csv_story_prefix(event_type: str, event_id: str) -> str:
    sequence = event_id[-2:] if len(event_id) >= 2 else event_id
    if event_type == "produce_events" and re.fullmatch(r"[23]\d{8}", event_id):
        return "TE" if sequence == "11" else sequence
    if event_type == "produce_events" and re.fullmatch(r"3(?:000[1-8])\d{3}\d{2}", event_id):
        return sequence
    if event_type == "game_event_communications" and re.fullmatch(r"4001\d{5}", event_id):
        if sequence == "01":
            return "序章"
        if sequence == "08":
            return "终章"
        if sequence.isdigit() and 2 <= int(sequence) <= 7:
            return f"{int(sequence) - 1:02d}"
    match = re.fullmatch(r"1\d{3}(\d{3})(\d{2,3})", event_id) if event_type == "produce_events" else None
    if match:
        mode, story = match.groups()
        main_sequences = {
            "000": {"01", "02"},
            "001": {"01", "02", "03", "04", "05", "11"},
            "002": {"01", "02", "11"},
            "003": {"01", "02", "03", "04", "05", "09"},
            "004": {"01", "02", "03", "04", "05", "06"},
            "005": {"01", "02", "03", "04", "05", "06"},
        }
        if story in main_sequences.get(mode, set()):
            return "TE" if story == "11" else story
    return ""


def safe_filename_part(value: object, fallback: str) -> str:
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "＿", str(value or "").strip())
    text = text.rstrip(" .")
    return text[:160] or fallback


def scenario_csv_filename(metadata: dict[str, str], corrected: bool = False) -> str:
    event_type = str(metadata.get("eventType") or "")
    event_id = str(metadata.get("eventId") or "")
    prefix = csv_story_prefix(event_type, event_id)
    title = safe_filename_part(metadata.get("storyTitle"), event_id)
    correction = "【校】" if corrected else ""
    numbered = f"{safe_filename_part(prefix, event_id)}." if prefix else ""
    return f"{correction}{numbered}{title}.csv"


def fetch_scenario_tracks(event_type: str, event_id: str) -> list[object]:
    errors = []
    for root in REMOTE_SCENARIO_ROOTS:
        try:
            value = request_public_json(f"{root}/{event_type}/{event_id}.json", max_bytes=16 * 1024 * 1024)
            if not isinstance(value, list) or not value:
                raise ValueError("scenario JSON is not a non-empty array")
            return value
        except Exception as error:
            errors.append(f"{root}: {error}")
    raise ValueError("剧情抓取失败：" + " | ".join(errors))


def normalize_translator_name(value: object) -> str:
    translator = str(value or "").strip()
    if len(translator) > 80:
        raise ValueError("translator must be 80 characters or fewer")
    return translator


def ensure_scenario_csv_metadata(
    content: str, event_type: str, event_id: str, translator: str = ""
) -> str:
    """Add/update the two footer rows used by the legacy translation tools.

    SC-VIEWER resolves the original scenario JSON from the ``info`` row rather
    than from the dialogue IDs.  Keep the translator row as a separate footer
    so files can still be imported into the original page-game translation
    workflow.
    """
    has_bom = content.startswith("\ufeff")
    source = content.lstrip("\ufeff")
    rows = list(csv.reader(io.StringIO(source, newline="")))
    if not rows or not {"id", "name", "text", "trans"}.issubset(
        {str(cell).strip().lower() for cell in rows[0]}
    ):
        raise ValueError("CSV header id,name,text,trans was not found")
    header = [str(cell).strip().lower() for cell in rows[0]]
    indexes = {key: header.index(key) for key in ("id", "name", "text", "trans")}
    json_path = f"{event_type}/{event_id}.json"
    info_row = next(
        (row for row in rows[1:] if len(row) > indexes["id"] and str(row[indexes["id"]]).strip().lower() == "info"),
        None,
    )
    if info_row is None:
        info_row = []
        rows.append(info_row)
    while len(info_row) < len(header):
        info_row.append("")
    info_row[indexes["id"]] = "info"
    info_row[indexes["name"]] = json_path
    translator_row = next(
        (row for row in rows[1:] if len(row) > indexes["id"] and str(row[indexes["id"]]).strip() == "译者"),
        None,
    )
    if translator_row is None:
        translator_row = [""] * len(header)
        translator_row[indexes["id"]] = "译者"
        rows.append(translator_row)
    normalized_translator = normalize_translator_name(translator)
    if normalized_translator:
        translator_row[indexes["name"]] = normalized_translator
    output = io.StringIO(newline="")
    csv.writer(output, lineterminator="\n").writerows(rows)
    return ("\ufeff" if has_bom else "") + output.getvalue()


def tracks_to_csv(
    tracks: list[object], event_type: str = "", event_id: str = "", translator: str = ""
) -> str:
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\n")
    writer.writerow(["id", "name", "text", "trans"])
    for track in tracks:
        if not isinstance(track, dict):
            continue
        field = "text" if isinstance(track.get("text"), str) else "select" if isinstance(track.get("select"), str) else ""
        if not field:
            continue
        identifier = "select" if field == "select" else str(track.get("id") or "0000000000000")
        speaker = "" if field == "select" else str(track.get("speaker") or "")
        source = str(track.get(field) or "").replace("\\n", "\n").replace("\r\n", "\n").replace("\r", "\n")
        writer.writerow([identifier, speaker, source.replace("\n", "\\n"), ""])
    if event_type and event_id:
        writer.writerow(["info", f"{event_type}/{event_id}.json", "", ""])
        writer.writerow(["译者", normalize_translator_name(translator), "", ""])
    return output.getvalue()


def scenario_group_signature(event_type: str, event_id: str) -> str:
    if event_type == "special_communications":
        match = re.fullmatch(r"4902(\d{3})(\d{3})", event_id)
        if match:
            return f"4902{match.group(1)}"
        match = re.fullmatch(r"490(\d{2})0(\d{3})", event_id)
        if match:
            return f"490{match.group(1)}"
    return event_id[:-2] if len(event_id) > 2 else event_id


def character_id_from_speaker(value: object) -> str:
    speaker = str(value or "").strip()
    if not speaker:
        return ""
    for character_id, (_, _, aliases) in CHARACTER_ARCHIVE_INFO.items():
        if any(speaker == alias or (len(alias) >= 2 and alias in speaker) for alias in aliases):
            return character_id
    return ""


def character_ids_from_tracks(tracks: list[object]) -> set[str]:
    return {
        character_id
        for track in tracks
        if isinstance(track, dict)
        for character_id in [character_id_from_speaker(track.get("speaker"))]
        if character_id
    }


def activity_unit_label(tracks: list[object]) -> str:
    unit_labels = {
        CHARACTER_ARCHIVE_INFO[character_id][1]
        for character_id in character_ids_from_tracks(tracks)
        if character_id in CHARACTER_ARCHIVE_INFO
        and CHARACTER_ARCHIVE_INFO[character_id][1].endswith("组活")
    }
    if len(unit_labels) == 1:
        return next(iter(unit_labels))
    if len(unit_labels) > 1:
        return "跨组组活"
    return ""


def special_occasion_label(tracks: list[object]) -> str:
    corpus = "\n".join(
        str(track.get("text") or track.get("select") or "")
        for track in tracks if isinstance(track, dict)
    )
    checks = (
        ("白色情人节", r"ホワイト\s*デー|白色情人节"),
        ("万圣节", r"ハロウィン|トリック[・･ ]?オア[・･ ]?トリート|万圣节"),
        ("圣诞节", r"クリスマス|サンタクロース|サンタ|圣诞"),
        ("情人节", r"バレンタイン|情人节"),
    )
    for label, pattern in checks:
        if re.search(pattern, corpus, flags=re.I):
            return label
    return "特殊剧情"


def detected_year(payload: dict[str, object]) -> str:
    value = str(payload.get("updateDetectedAt") or "").strip()
    match = re.match(r"^(20\d{2})-", value)
    return match.group(1) if match else ""


def group_archive_stem(
    event_type: str,
    event_ids: list[str],
    tracks_by_id: dict[str, list[object]],
    metadata_by_id: dict[str, dict[str, str]],
    payload: dict[str, object],
) -> str:
    first_id = event_ids[0]
    all_tracks = [track for event_id in event_ids for track in tracks_by_id[event_id]]
    if event_type == "game_event_communications":
        match = re.match(r"^4001(\d{3})", first_id)
        number = str(int(match.group(1))) if match else first_id
        unit = activity_unit_label(all_tracks)
        return f"第{number}次组活{f'-{unit}' if unit else ''}"
    if event_type == "produce_events" and re.fullmatch(r"[23]\d{8}", first_id):
        character_id = first_id[1:4]
        short_name = CHARACTER_ARCHIVE_INFO.get(character_id, (f"角色{character_id}", "", ()))[0]
        card_type = "P卡" if first_id.startswith("2") else "S卡"
        card_name = next((
            str(metadata.get("cardName") or "").strip()
            for metadata in metadata_by_id.values()
            if str(metadata.get("cardName") or "").strip()
        ), "")
        bracket = re.search(r"【[^】]+】", card_name)
        title = bracket.group(0) if bracket else card_name
        return f"{short_name}{card_type}{f'・{title}' if title else ''}"
    if event_type == "produce_events":
        unit_match = re.fullmatch(r"3(\d{4})(\d{3})\d{2}", first_id)
        if unit_match and unit_match.group(1) in UNIT_PRODUCE_ARCHIVE_LABELS:
            unit = UNIT_PRODUCE_ARCHIVE_LABELS[unit_match.group(1)]
            return f"{unit}-A.X.E.8."
    if event_type == "special_communications":
        occasion = special_occasion_label(all_tracks)
        if not occasion.endswith("剧情"):
            occasion += "剧情"
        year = detected_year(payload)
        return f"{year}年{occasion}" if year else occasion
    return f"{scenario_group_signature(event_type, first_id)}__"


def export_scenario_group(payload: dict[str, object]) -> tuple[bytes, str, int]:
    event_type = validate_key(payload.get("eventType"), "eventType")
    raw_ids = payload.get("eventIds")
    if not isinstance(raw_ids, list):
        raise ValueError("eventIds must be an array")
    event_ids = list(dict.fromkeys(validate_key(value, "eventId") for value in raw_ids))
    translator = normalize_translator_name(payload.get("translator"))
    if not event_ids or len(event_ids) > 160:
        raise ValueError("整组导出必须包含 1 到 160 个剧情编号")
    signatures = {scenario_group_signature(event_type, value) for value in event_ids}
    if len(signatures) != 1:
        raise ValueError("整组导出的剧情编号必须属于同一张卡或同一次活动")

    ordered_ids = sorted(event_ids, key=(
        (lambda value: (0, int(value)))
        if event_type == "special_communications"
        else (lambda value: (0, int(value[-2:])) if value[-2:].isdigit() else (1, value))
    ))
    tracks_by_id = {event_id: fetch_scenario_tracks(event_type, event_id) for event_id in ordered_ids}
    metadata_by_id = {event_id: resolve_scenario_metadata(event_type, event_id) for event_id in ordered_ids}
    archive = io.BytesIO()
    used_names: set[str] = set()
    special_character_counts: dict[str, int] = {}
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as bundle:
        for event_id in ordered_ids:
            tracks = tracks_by_id[event_id]
            metadata = metadata_by_id[event_id]
            if event_type == "special_communications":
                character_ids = character_ids_from_tracks(tracks)
                character_id = sorted(character_ids)[0] if character_ids else ""
                short_name = CHARACTER_ARCHIVE_INFO.get(character_id, (event_id, "", ()))[0]
                special_character_counts[short_name] = special_character_counts.get(short_name, 0) + 1
                filename = f"{safe_filename_part(short_name, event_id)}{special_character_counts[short_name]:02d}.csv"
            else:
                filename = scenario_csv_filename(metadata)
            if filename in used_names:
                filename = f"{event_id}.{filename}"
            used_names.add(filename)
            bundle.writestr(
                filename,
                tracks_to_csv(tracks, event_type, event_id, translator).encode("utf-8-sig"),
            )
    archive_stem = group_archive_stem(event_type, ordered_ids, tracks_by_id, metadata_by_id, payload)
    return archive.getvalue(), f"{safe_filename_part(archive_stem, 'scenario-group')}.zip", len(event_ids)


def scenario_group_summary(payload: dict[str, object]) -> dict[str, str]:
    event_type = validate_key(payload.get("eventType"), "eventType")
    raw_ids = payload.get("eventIds")
    if not isinstance(raw_ids, list):
        raise ValueError("eventIds must be an array")
    event_ids = list(dict.fromkeys(validate_key(value, "eventId") for value in raw_ids))
    if not event_ids or len(event_ids) > 160:
        raise ValueError("整组识别必须包含 1 到 160 个剧情编号")
    signatures = {scenario_group_signature(event_type, value) for value in event_ids}
    if len(signatures) != 1:
        raise ValueError("整组识别的剧情编号必须属于同一张卡、同一次活动或同批特殊剧情")
    ordered_ids = sorted(event_ids, key=(
        (lambda value: (0, int(value)))
        if event_type == "special_communications"
        else (lambda value: (0, int(value[-2:])) if value[-2:].isdigit() else (1, value))
    ))
    cache_key = f"{event_type}/{detected_year(payload)}/{'|'.join(ordered_ids)}"
    cached = SCENARIO_GROUP_SUMMARY_CACHE.get(cache_key)
    if cached:
        return cached
    tracks_by_id = {event_id: fetch_scenario_tracks(event_type, event_id) for event_id in ordered_ids}
    metadata_by_id = {event_id: resolve_scenario_metadata(event_type, event_id) for event_id in ordered_ids}
    label = group_archive_stem(event_type, ordered_ids, tracks_by_id, metadata_by_id, payload)
    result = {"label": label, "archiveName": f"{safe_filename_part(label, 'scenario-group')}.zip"}
    SCENARIO_GROUP_SUMMARY_CACHE[cache_key] = result
    if event_type == "game_event_communications":
        persist_activity_library_metadata(ordered_ids[0], label)
    elif event_type == "produce_events":
        card_name = next((
            str(metadata.get("cardName") or "").strip()
            for metadata in metadata_by_id.values()
            if str(metadata.get("cardName") or "").strip()
        ), "")
        card_id = next((
            str(metadata.get("cardId") or "").strip()
            for metadata in metadata_by_id.values()
            if str(metadata.get("cardId") or "").strip()
        ), "")
        persist_card_library_metadata(ordered_ids[0], card_name, card_id)
    return result


def official_card_resource_definition(kind: str, raw_id: object) -> tuple[str, str, int]:
    card_id = validate_key(raw_id, "card id")
    if not re.fullmatch(r"[0-9]{10}", card_id):
        raise ValueError("Invalid card ID")
    definitions = {
        "produce-still": (f"images/content/idols/card/{card_id}.jpg", "image/", MAX_EXTERNAL_CARD_SIZE),
        "support-still": (f"images/content/support_idols/card/{card_id}.jpg", "image/", MAX_EXTERNAL_CARD_SIZE),
        "produce-movie": (f"movies/idols/card/{card_id}.mp4", "video/", MAX_EXTERNAL_MOVIE_SIZE),
        "produce-costume-movie": (f"movies/idols/card_costume/{card_id}.mp4", "video/", MAX_EXTERNAL_MOVIE_SIZE),
    }
    if kind not in definitions:
        raise ValueError(f"Unsupported card resource: {kind!r}")
    return definitions[kind]


def monitor_listener_active(state: dict[str, object], within_seconds: int = 20 * 60) -> bool:
    value = str(state.get("lastObservedAt") or "")
    try:
        observed = datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return False
    return 0 <= time.time() - observed <= within_seconds


def public_official_resource_attempt(value: dict[str, object]) -> dict[str, object]:
    """Expose diagnostics, never raw error strings or authenticated CDN URLs."""
    phase = value.get('phase') if value.get('phase') in {'resolve', 'download', 'import', 'complete'} else ''
    result = value.get('result') if value.get('result') in {'ready', 'retry'} else ''
    code = str(value.get('errorCode') or '')
    code = code if re.fullmatch(r'[a-z-]{0,48}', code) else ''
    reasons = {
        'html-response': '官方地址返回 HTML 页面，并非图片或视频',
        'hash-not-ready': '等待页游进入已登录页面',
        'hash-client-missing': '页游原生资源索引队列尚未就绪',
        'hash-response-invalid': '全局资源 hash 索引结构无效',
        'hash-request-failed': '全局资源 hash 请求失败',
        'hash-timeout': '全局资源 hash 请求仍在等待，不叠加请求',
        'hash-missing': '索引尚无本卡 hash，等待页游资源更新',
    }
    reason = ('已下载并通过本地校验' if result == 'ready' else reasons.get(code) or
              {'resolve': '资源地址解析尚未就绪', 'import': '本地导入或文件校验失败'}.get(
                  phase, '官方下载未成功，等待重试'))
    public = dict(phase=phase, result=result, errorCode=code, reason=reason)
    for key in ('attemptedAt', 'nextRetryAt'):
        date = str(value.get(key) or '')
        try:
            public[key] = datetime.fromisoformat(date.replace('Z', '+00:00')).isoformat()
        except ValueError:
            public[key] = ''
    try:
        status = int(value.get('httpStatus') or 0)
    except (ValueError, TypeError):
        status = 0
    public['httpStatus'] = status if 0 <= status <= 599 else 0
    return public


def sync_completed_card_resource(state: dict[str, object], kind: str, card_id: str,
                                 relative: str, source: str = '') -> None:
    """Caller validates bytes first. Local completion is not mirror availability."""
    saved, key = f'assets/{relative}', f'{kind}/{card_id}'
    value = state.setdefault('resourceRequests', {}).setdefault(key, {
        'key': key, 'kind': kind, 'cardId': card_id, 'path': relative, 'requestedAt': '',
    })
    value.update(status='ready', saved=saved)
    value.setdefault('completedAt', utc_now())
    if source:
        value['source'] = source
    prefix = 'dynamicCard' if 'movie' in kind else 'staticCard'
    card_type = 'Support' if kind == 'support-still' else 'Produce'
    resource = state.setdefault('cardResources', {}).setdefault(f'{card_type}/{card_id}', {
        'key': f'{card_type}/{card_id}', 'cardId': card_id, 'cardType': card_type,
    })
    fields = {f'{prefix}Status': 'available', f'{prefix}SyncStatus': 'synced',
              f'{prefix}Saved': saved, f'{prefix}Path': relative, f'{prefix}Verification': 'verified'}
    if source:
        fields[f'{prefix}Source'] = source
    if source == 'community-mirror':
        fields[f'{prefix}MirrorStatus'] = 'available'
    for row in [resource, *(state.get('entries') or {}).values()]:
        if (isinstance(row, dict) and row.get('officialScenarioConfirmed') is not False
                and str(row.get('cardId') or '') == card_id):
            row.update(fields)
            row.update(monitor_card_release_fields(row))


def sync_missing_card_resource(state: dict[str, object], kind: str, card_id: str) -> None:
    prefix = 'dynamicCard' if 'movie' in kind else 'staticCard'
    for row in [*(state.get('cardResources') or {}).values(), *(state.get('entries') or {}).values()]:
        if (not isinstance(row, dict) or row.get('officialScenarioConfirmed') is False
                or str(row.get('cardId') or '') != card_id):
            continue
        row[f'{prefix}SyncStatus'] = 'missing'
        row[f'{prefix}Verification'] = 'unverified'
        row.pop(f'{prefix}Saved', None)
        if row.get(f'{prefix}Status') == 'available':
            row[f'{prefix}Status'] = 'listed'
        row.update(monitor_card_release_fields(row))


def request_official_card_resource(kind: str, raw_id: object) -> dict[str, object]:
    card_id = validate_key(raw_id, "card id")
    relative, _, _ = official_card_resource_definition(kind, card_id)
    destination = validated_asset_path(relative)
    requested_at = utc_now()
    with MONITOR_STATE_LOCK:
        state = read_monitor_state()
        requests = state.setdefault("resourceRequests", {})
        key = f"{kind}/{card_id}"
        ready = valid_card_resource_file(destination, 'movie' in kind)
        previous = requests.get(key)
        deduplicated = isinstance(previous, dict) and previous.get('status') == 'pending' and not ready
        if ready:
            sync_completed_card_resource(state, kind, card_id, relative)
        elif not deduplicated:
            if isinstance(previous, dict) and previous.get('status') == 'ready':
                sync_missing_card_resource(state, kind, card_id)
            requests[key] = dict(key=key, kind=kind, cardId=card_id, path=relative,
                                 status='pending', requestedAt=requested_at)
        active = monitor_listener_active(state)
        if not deduplicated:
            write_monitor_state(state)
        request = requests[key]
    return {"status": 'ready' if ready else 'pending', "kind": kind, "cardId": card_id,
            "path": relative, "saved": f'assets/{relative}' if ready else '',
            "requestedAt": request.get('requestedAt') or '',
            "listenerActive": active, "deduplicated": deduplicated}


def pending_official_card_resource_requests() -> dict[str, object]:
    changed = False
    attempts = {f"{row.get('kind')}/{row.get('cardId')}": public_official_resource_attempt(row)
                for row in official_resource_attempts()['items'] if isinstance(row, dict)}
    with MONITOR_STATE_LOCK:
        state = read_monitor_state()
        requests = state.setdefault("resourceRequests", {})
        pending: list[dict[str, str]] = []
        public_requests: list[dict[str, object]] = []
        for key, value in list(requests.items()):
            if not isinstance(value, dict):
                continue
            try:
                kind, card_id = str(value.get('kind') or ''), str(value.get('cardId') or '')
                relative, _, _ = official_card_resource_definition(kind, card_id)
                if key != f'{kind}/{card_id}':
                    raise ValueError('Invalid request key')
                destination = validated_asset_path(relative)
            except ValueError:
                requests.pop(key, None)
                changed = True
                continue
            ready = valid_card_resource_file(destination, 'movie' in kind)
            prefix = 'dynamicCard' if 'movie' in kind else 'staticCard'
            resource = (state.get('cardResources') or {}).get(
                f"{'Support' if kind == 'support-still' else 'Produce'}/{card_id}") or {}
            if ready and (value.get('status') != 'ready' or resource.get(f'{prefix}SyncStatus') != 'synced'
                          or resource.get(f'{prefix}Saved') != f'assets/{relative}'):
                sync_completed_card_resource(state, kind, card_id, relative)
                changed = True
            elif not ready and value.get('status') == 'ready':
                value.update(status='pending', requestedAt=utc_now())
                value.pop('completedAt', None)
                value.pop('saved', None)
                sync_missing_card_resource(state, kind, card_id)
                changed = True
            request = dict(kind=kind, cardId=card_id, path=relative,
                           requestedAt=str(value.get('requestedAt') or ''))
            if not ready:
                pending.append(request)
            public_requests.append({**request, 'status': 'ready' if ready else 'pending',
                'saved': f'assets/{relative}' if ready else '',
                'completedAt': str(value.get('completedAt') or '') if ready else '',
                'lastAttempt': attempts.get(key, {})})
        if changed:
            write_monitor_state(state)
        active = monitor_listener_active(state)
    return {"items": sorted(pending, key=lambda row: row["requestedAt"], reverse=True),
            "count": len(pending), "requests": public_requests, "listenerActive": active}


def official_resource_attempts() -> dict[str, object]:
    path = MONITOR_STATE.parent / 'official-resource-attempts.json'
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        items = data.get('items', []) if isinstance(data, dict) else []
        return {'items': items[-200:] if isinstance(items, list) else []}
    except (OSError, ValueError):
        return {'items': []}


def record_official_resource_attempt(payload: dict[str, object]) -> dict[str, object]:
    card_id, kind = str(payload.get('cardId') or ''), str(payload.get('kind') or '')
    if not re.fullmatch(r'\d{10}', card_id):
        raise ValueError('Invalid card ID')
    relative, _, _ = official_card_resource_definition(kind, card_id)
    if payload.get('phase') not in {'resolve', 'download', 'import', 'complete'} or payload.get('result') not in {'ready', 'retry'}:
        raise ValueError('Invalid attempt result')
    row = {key: str(payload.get(key) or '')[:180] for key in
           ('scriptVersion', 'attemptedAt', 'phase', 'result', 'reason', 'nextRetryAt', 'assetVersion')}
    row.update(cardId=card_id, kind=kind, path=relative, source='official-cdn-direct',
               receivedAt=utc_now(), releaseWindow=payload.get('releaseWindow') is True)
    code = str(payload.get('errorCode') or '')
    row['errorCode'] = code if re.fullmatch(r'[a-z-]{0,48}', code) else ''
    row['responseKind'] = payload.get('responseKind') if payload.get('responseKind') in {'html', 'image', 'video', 'other'} else ''
    row['hashPrefixed'] = payload.get('hashPrefixed') is True
    for key, maximum in [('httpStatus', 599), ('bytes', MAX_BODY_SIZE), ('elapsedMs', 3600000)]:
        value = int(payload.get(key) or 0)
        if not 0 <= value <= maximum:
            raise ValueError('Invalid attempt metric')
        row[key] = value
    # Keep this small and separate from the full scenario library. Never retain
    # arbitrary error text, CDN URL/query parameters, headers or game credentials.
    with MONITOR_STATE_LOCK:
        items = official_resource_attempts()['items']
        items.append(row)
        atomic_write_text(MONITOR_STATE.parent / 'official-resource-attempts.json',
                          json.dumps({'items': items[-200:]}, ensure_ascii=False, indent=2) + '\n')
    return {'recorded': True}


def complete_official_card_resource_request(kind: str, raw_id: object, saved: object,
                                           source: str = '') -> None:
    card_id = validate_key(raw_id, "card id")
    relative, _, _ = official_card_resource_definition(kind, card_id)
    if not valid_card_resource_file(validated_asset_path(relative), 'movie' in kind):
        raise ValueError('Card resource has not passed file validation')
    with MONITOR_STATE_LOCK:
        state = read_monitor_state()
        sync_completed_card_resource(state, kind, card_id, relative, source)
        write_monitor_state(state)


def cache_local_resource(relative: str, content: bytes) -> dict[str, object]:
    destination = validated_asset_path(relative)
    normalized = destination.relative_to(ASSET_ROOT).as_posix()
    for kind in ('produce-still', 'support-still', 'produce-movie', 'produce-costume-movie'):
        card_id = destination.stem
        if re.fullmatch(r'[0-9]{10}', card_id) and official_card_resource_definition(kind, card_id)[0] == normalized:
            # The file and its local-import marker are one short transaction;
            # an in-flight game download cannot slip between these two writes.
            with MONITOR_STATE_LOCK:
                result = import_official_card_resource(kind, card_id, content)
                result['source'] = 'local-import'
                state = read_monitor_state()
                sync_completed_card_resource(state, kind, card_id, normalized, 'local-import')
                write_monitor_state(state)
            return result
    atomic_write_bytes(destination, content)
    return {'saved': str(destination.relative_to(PROJECT_ROOT)).replace('\\', '/'), 'bytes': len(content)}


def fetch_community_card_resource(kind: str, raw_id: object) -> dict[str, object]:
    card_id = validate_key(raw_id, "card id")
    relative, expected_type, max_size = official_card_resource_definition(kind, card_id)
    remote_url = f"{COMMUNITY_CARD_ROOT}/{relative}"
    destination = validated_asset_path(relative)
    if valid_card_resource_file(destination, 'movie' in kind):
        return {
            "saved": str(destination.relative_to(PROJECT_ROOT)).replace("\\", "/"),
            "bytes": destination.stat().st_size,
            "source": remote_url,
            "cached": True,
        }
    request = Request(remote_url, headers={
        "User-Agent": "Mozilla/5.0 ShinyScenarioWorkshop/1.0",
        "Referer": "https://shinycolors.moe/",
    })
    with EXTERNAL_REQUEST_SLOTS, urlopen(request, timeout=45) as response:
        content_type = str(response.headers.get("Content-Type") or "").lower()
        if content_type and not content_type.startswith(expected_type):
            raise ValueError(f"Unexpected community card content type: {content_type}")
        content = response.read(max_size + 1)
    if len(content) < 512 or len(content) > max_size:
        raise ValueError("Community card resource size is invalid")
    import_official_card_resource(kind, card_id, content, content_type)
    return {
        "saved": str(destination.relative_to(PROJECT_ROOT)).replace("\\", "/"),
        "bytes": len(content),
        "source": remote_url,
    }


def import_official_card_resource(
    kind: str,
    raw_id: object,
    content: bytes,
    content_type: str = "",
) -> dict[str, object]:
    """Persist a card resource fetched inside the authenticated game page.

    The userscript resolves the current asset-map hash/encrypted URL in page
    context, downloads the resource with the game's own session, then sends
    only the resulting media bytes to this local endpoint.
    """
    card_id = validate_key(raw_id, "card id")
    relative, expected_type, max_size = official_card_resource_definition(kind, card_id)
    normalized_type = str(content_type or "").split(";", 1)[0].strip().lower()
    if normalized_type and normalized_type != "application/octet-stream" and not normalized_type.startswith(expected_type):
        raise ValueError(f"Unexpected official card content type: {normalized_type}")
    if len(content) < 512 or len(content) > min(max_size, MAX_BODY_SIZE):
        raise ValueError("Official card resource size is invalid")
    if expected_type == "image/":
        is_image = (
            content.startswith(b"\xff\xd8\xff")
            or content.startswith(b"\x89PNG\r\n\x1a\n")
            or (content.startswith(b"RIFF") and content[8:12] == b"WEBP")
        )
        if not is_image:
            raise ValueError("Official card image signature is invalid")
    elif len(content) < 12 or content[4:8] != b"ftyp":
        raise ValueError("Official card movie signature is invalid")
    destination = validated_asset_path(relative)
    atomic_write_bytes(destination, content)
    return {
        "saved": str(destination.relative_to(PROJECT_ROOT)).replace("\\", "/"),
        "bytes": len(content),
        "source": "official-game-session",
        "kind": kind,
        "cardId": card_id,
    }


def receive_official_card_resource(kind: str, raw_id: object, content: bytes,
                                  content_type: str = '') -> dict[str, object]:
    """Commit an official response unless a user already satisfied this request."""
    card_id = validate_key(raw_id, 'card id')
    relative, _, _ = official_card_resource_definition(kind, card_id)
    destination = validated_asset_path(relative)
    with MONITOR_STATE_LOCK:
        state = read_monitor_state()
        request = (state.get('resourceRequests') or {}).get(f'{kind}/{card_id}') or {}
        if (request.get('status') == 'ready' and request.get('source') == 'local-import'
                and valid_card_resource_file(destination, 'movie' in kind)):
            return dict(saved=f'assets/{relative}', bytes=destination.stat().st_size,
                        source='local-import', kind=kind, cardId=card_id,
                        cached=True, retainedLocal=True)
        result = import_official_card_resource(kind, card_id, content, content_type)
        sync_completed_card_resource(state, kind, card_id, relative, 'official-game-session')
        write_monitor_state(state)
        return result


class ViewerRequestHandler(SimpleHTTPRequestHandler):
    server_version = "ShinyScenarioViewer/1.0"

    def guess_type(self, path: str) -> str:
        content_type = super().guess_type(path)
        if ";" not in content_type and (
            content_type.startswith("text/")
            or content_type in {"application/javascript", "application/json"}
        ):
            return f"{content_type}; charset=utf-8"
        return content_type

    def end_headers(self) -> None:
        request_path = urlparse(self.path).path.lower()
        if request_path.endswith((".html", ".js", ".css", ".csv")):
            self.send_header("Cache-Control", "no-store")
        if request_path.endswith(".mp4"):
            self.send_header("Accept-Ranges", "bytes")
        super().end_headers()

    @separate_slow_requests
    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/health":
            self._send_json({
                "service": SERVICE_ID, "workspaceId": self.server.workspace_identity,
                "serverMode": "bounded-threaded", "protocol": 1,
                "httpWorkers": self.server.max_clients,
                "slowRequestWorkers": self.server.slow_clients,
            })
            return
        if parsed.path == "/api/offline-export/jobs":
            if self.headers.get('Host') not in (f'127.0.0.1:{PORT}', f'localhost:{PORT}'):
                self._send_json({'error': 'Local host required'}, status=403)
                return
            try:
                self._send_json(offline_export_relay(PROJECT_ROOT, 'GET', '/jobs'))
            except Exception as error:
                self._send_json({'error': str(error)}, status=503)
            return
        if parsed.path == "/api/state":
            self._send_json({
                "speakers": read_speaker_rows(),
                "speakerArchive": str(SPEAKER_CSV),
                "legacySpeakerArchive": str(LEGACY_SPEAKER_CSV),
            })
            return
        if parsed.path == "/api/scenario-metadata":
            try:
                query = parse_qs(parsed.query)
                self._send_json(resolve_scenario_metadata(
                    (query.get("eventType") or [""])[0],
                    (query.get("eventId") or [""])[0],
                ))
            except ValueError as error:
                self._send_json({"error": str(error)}, status=400)
            return
        if parsed.path == "/api/video-export/status":
            try:
                query = parse_qs(parsed.query)
                job = get_video_export_job((query.get("job") or [""])[0])
                self._send_json(public_video_export_job(job))
            except ValueError as error:
                self._send_json({"error": str(error)}, status=400)
            return
        if parsed.path == "/api/obs-export/status":
            try:
                query = parse_qs(parsed.query)
                self._send_json(OBS_EXPORT_MANAGER.get_public((query.get("job") or [""])[0]))
            except ValueError as error:
                self._send_json({"error": str(error)}, status=400)
            return
        # LOCAL_MONITOR_BEGIN
        if parsed.path == "/api/game-update-monitor":
            self._send_json(monitor_public_state(read_monitor_state()))
            return
        if parsed.path == "/api/scenario-library-labels":
            self._send_json(public_scenario_library_labels())
            return
        if parsed.path == "/api/official-card-resource-attempts":
            self._send_json(official_resource_attempts())
            return
        if parsed.path == "/api/official-card-resource-requests":
            self._send_json(pending_official_card_resource_requests())
            return
        if parsed.path == "/api/scenario-types":
            try:
                query = parse_qs(parsed.query)
                event_id = (query.get("eventId") or [""])[0]
                self._send_json({"eventId": event_id, "eventTypes": known_scenario_types(event_id)})
            except ValueError as error:
                self._send_json({"error": str(error)}, status=400)
            return
        # LOCAL_MONITOR_END
        if parsed.path.lower().endswith(".mp4") and self.headers.get("Range"):
            self._send_media_range(parsed.path, self.headers["Range"])
            return
        super().do_GET()

    def _send_media_range(self, request_path: str, range_header: str) -> None:
        try:
            media_path = viewer_path(PROJECT_ROOT, Path(self.translate_path(request_path)))
        except (ValueError, OSError, RuntimeError):
            self.send_error(403, "Media path is outside the project")
            return
        if not media_path.is_file():
            self.send_error(404, "Media file not found")
            return

        size = media_path.stat().st_size
        match = re.fullmatch(r"bytes=(\d*)-(\d*)", str(range_header or "").strip())
        if not match or size <= 0:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.end_headers()
            return

        start_text, end_text = match.groups()
        if start_text:
            start = int(start_text)
            end = int(end_text) if end_text else size - 1
        elif end_text:
            suffix_length = int(end_text)
            start = max(0, size - suffix_length)
            end = size - 1
        else:
            start, end = 0, size - 1
        end = min(end, size - 1)
        if start < 0 or start >= size or end < start:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.end_headers()
            return

        length = end - start + 1
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(str(media_path)))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(length))
        self.send_header("Last-Modified", self.date_time_string(media_path.stat().st_mtime))
        self.end_headers()
        with media_path.open("rb") as stream:
            stream.seek(start)
            remaining = length
            while remaining > 0:
                chunk = stream.read(min(64 * 1024, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    @separate_slow_requests
    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        try:
            if parsed.path.startswith('/api/offline-export/'):
                route = parsed.path.removeprefix('/api/offline-export')
                expected = self.headers.get('Host')
                if (expected not in (f'127.0.0.1:{PORT}', f'localhost:{PORT}')
                        or self.headers.get('X-SSV-Offline') != '1'
                        or self.headers.get('Origin') not in (None, f'http://{expected}')):
                    self._send_json({'error': 'Only the local workshop may submit export jobs'}, status=403)
                    return
                if route == '/attention':
                    payload = self._read_json()
                    result = progress_taskbar_attention(PROJECT_ROOT,
                        payload.get('action'), payload.get('token'), payload.get('ids', []))
                    self._send_json(result, status=400 if result.get('error') else 200)
                    return
                if route == '/resource-import':
                    query = parse_qs(parsed.query)
                    result = import_task_resource(PROJECT_ROOT, (query.get('id') or [''])[0],
                                                  (query.get('path') or [''])[0], self._read_body())
                    self._send_json(result, status=400 if result.get('error') else 200)
                    return
                if route not in ('/jobs', '/start', '/settings', '/resume', '/pause', '/pause-all', '/start-all', '/retry', '/cancel', '/open', '/open-root', '/resources'):
                    raise ValueError('Unknown offline export operation')
                result = offline_export_relay(PROJECT_ROOT, 'POST', route, self._read_json())
                self._send_json(result, status=400 if result.get('error') else 200)
                return
            if parsed.path == "/api/speakers":
                payload = self._read_json()
                entries = payload.get("entries")
                if not isinstance(entries, list):
                    raise ValueError("entries must be an array")
                self._send_json({"speakers": write_speaker_rows(entries)})
                return

            if parsed.path == "/api/video-export/create":
                self._send_json(create_video_export_job(self._read_json()), status=201)
                return

            if parsed.path == "/api/video-export/chunk":
                query = parse_qs(parsed.query)
                job_id = (query.get("job") or [""])[0]
                index_text = (query.get("index") or [""])[0]
                if not index_text.isdigit():
                    raise ValueError("Video export chunk index must be a non-negative integer")
                self._send_json(append_video_export_chunk(job_id, int(index_text), self._read_body()))
                return

            if parsed.path == "/api/video-export/finish":
                self._send_json(finish_video_export_job(self._read_json()), status=202)
                return

            if parsed.path == "/api/video-export/cancel":
                self._send_json(cancel_video_export_job(self._read_json()))
                return

            if parsed.path == "/api/obs/probe":
                self._send_json(OBS_EXPORT_MANAGER.probe(self._read_json()))
                return

            if parsed.path == "/api/obs-export/create":
                if not VIDEO_EXPORT_ENABLED:
                    raise ValueError("视频直出功能已暂停研发；当前版本不会启动 OBS 录制任务。")
                self._send_json(
                    OBS_EXPORT_MANAGER.create(self._read_json(), validate_key),
                    status=201,
                )
                return

            if parsed.path == "/api/obs-export/player-ready":
                self._send_json(OBS_EXPORT_MANAGER.player_ready(self._read_json()))
                return

            if parsed.path == "/api/obs-export/audio-chunk":
                query = parse_qs(parsed.query)
                job_id = (query.get("job") or [""])[0]
                index_text = (query.get("index") or [""])[0]
                if not index_text.isdigit():
                    raise ValueError("OBS audio chunk index must be a non-negative integer")
                self._send_json(
                    OBS_EXPORT_MANAGER.append_audio_chunk(job_id, int(index_text), self._read_body())
                )
                return

            if parsed.path == "/api/obs-export/player-finished":
                self._send_json(OBS_EXPORT_MANAGER.player_finished(self._read_json()), status=202)
                return

            if parsed.path == "/api/obs-export/player-error":
                self._send_json(OBS_EXPORT_MANAGER.player_error(self._read_json()))
                return

            if parsed.path == "/api/obs-export/cancel":
                self._send_json(OBS_EXPORT_MANAGER.cancel(self._read_json()))
                return

            # LOCAL_MONITOR_BEGIN
            if parsed.path == "/api/game-update-catalog-check":
                host = self.headers.get("Host")
                port = self.server.server_port
                if (host not in (f"localhost:{port}", f"127.0.0.1:{port}")
                        or self.headers.get("Origin") not in (None, f"http://{host}")):
                    self._send_json({"error": "只接受工坊本机的资料检查"}, status=403)
                    return
                if self.headers.get("Transfer-Encoding") or self.headers.get("Content-Length", "0") != "0":
                    self._send_json({"error": "资料检查不接受请求内容"}, status=400)
                    return
                started = maybe_start_monitor_enrichment(force=True)
                self._send_json({"started": started, "running": MONITOR_ENRICHMENT_RUNNING})
                return

            if parsed.path == "/api/game-update-observation":
                self._send_json(observe_game_updates(self._read_json()))
                return

            if parsed.path == "/api/game-update-status":
                self._send_json(update_game_monitor_status(self._read_json()))
                return

            if parsed.path == "/api/game-update-acknowledge":
                self._read_body()
                self._send_json(acknowledge_game_updates())
                return

            if parsed.path == "/api/official-card-resource-attempts":
                self._send_json(record_official_resource_attempt(self._read_json()))
                return
            if parsed.path == "/api/request-official-card-resource":
                query = parse_qs(parsed.query)
                kind = (query.get("kind") or [""])[0]
                card_id = (query.get("id") or [""])[0]
                self._read_body()
                self._send_json(request_official_card_resource(kind, card_id))
                return

            if parsed.path == "/api/rebuild-scenario-library-labels":
                self._read_body()
                if not LIBRARY_REBUILD_LOCK.acquire(blocking=False):
                    self._send_json({"error": "名称补全已在进行，请稍后刷新列表。", "retryable": True}, status=503)
                    return
                try:
                    self._send_json(public_scenario_library_labels(rebuild_scenario_library_metadata()))
                finally:
                    LIBRARY_REBUILD_LOCK.release()
                return
            # LOCAL_MONITOR_END

            if parsed.path == "/api/export-scenario-group":
                content, filename, count = export_scenario_group(self._read_json())
                self._send_bytes(
                    content,
                    "application/zip",
                    headers={
                        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}",
                        "X-Scenario-Count": str(count),
                    },
                )
                return

            if parsed.path == "/api/scenario-group-summary":
                self._send_json(scenario_group_summary(self._read_json()))
                return

            if parsed.path == "/api/fetch-card-resource":
                query = parse_qs(parsed.query)
                kind = (query.get("kind") or [""])[0]
                card_id = (query.get("id") or [""])[0]
                result = fetch_community_card_resource(kind, card_id)
                complete_official_card_resource_request(kind, card_id, result.get('saved'),
                                                       '' if result.get('cached') else 'community-mirror')
                self._send_json(result)
                return

            if parsed.path == "/api/import-official-card-resource":
                query = parse_qs(parsed.query)
                kind = (query.get("kind") or [""])[0]
                card_id = (query.get("id") or [""])[0]
                result = receive_official_card_resource(
                    kind,
                    card_id,
                    self._read_body(),
                    self.headers.get("Content-Type") or "",
                )
                self._send_json(result)
                return

            if parsed.path == "/api/resource-cache-status":
                payload = self._read_json()
                paths = payload.get("paths")
                if not isinstance(paths, list) or len(paths) > 4096:
                    raise ValueError("paths must be an array with at most 4096 entries")
                present: list[str] = []
                missing: list[str] = []
                total_bytes = 0
                for value in dict.fromkeys(str(item or "").replace("\\", "/").lstrip("/") for item in paths):
                    destination = validated_asset_path(value)
                    if destination.is_file() and destination.stat().st_size > 0:
                        present.append(value)
                        total_bytes += destination.stat().st_size
                    else:
                        missing.append(value)
                self._send_json({
                    "version": 1,
                    "present": present,
                    "missing": missing,
                    "bytes": total_bytes,
                })
                return

            if parsed.path == "/api/cache-resource":
                query = parse_qs(parsed.query)
                relative = (query.get("path") or [""])[0]
                content = self._read_body()
                self._send_json(cache_local_resource(relative, content))
                return

            if parsed.path == "/api/save-export":
                payload = self._read_json()
                kind = str(payload.get("kind") or "").strip().lower()
                if kind not in {"japanese", "translated"}:
                    raise ValueError("kind must be japanese or translated")
                event_type = validate_key(payload.get("eventType"), "eventType")
                event_id = validate_key(payload.get("eventId"), "eventId")
                content = payload.get("content")
                if not isinstance(content, str):
                    tracks = payload.get("tracks")
                    if not isinstance(tracks, list):
                        raise ValueError("content or tracks is required")
                    content = json.dumps(tracks, ensure_ascii=False, indent=2) + "\n"
                destination = EXPORT_ROOT / kind / event_type / f"{event_id}.json"
                atomic_write_text(destination, content)
                self._send_json({
                    "saved": str(destination.relative_to(PROJECT_ROOT)).replace("\\", "/"),
                    "bytes": len(content.encode("utf-8")),
                })
                return

            if parsed.path == "/api/save-translation":
                payload = self._read_json()
                event_type = validate_key(payload.get("eventType"), "eventType")
                event_id = validate_key(payload.get("eventId"), "eventId")
                content = payload.get("content")
                if not isinstance(content, str):
                    raise ValueError("content must be a string")
                content = ensure_scenario_csv_metadata(
                    content, event_type, event_id, normalize_translator_name(payload.get("translator"))
                )
                destination = TRANSLATION_ROOT / event_type / f"{event_id}.csv"
                atomic_write_text(destination, content)
                self._send_json({
                    "saved": str(destination.relative_to(PROJECT_ROOT)).replace("\\", "/"),
                    "bytes": len(content.encode("utf-8")),
                })
                return

            self.send_error(404, "Unknown API route")
        except (ValueError, json.JSONDecodeError) as error:
            self._send_json({"error": str(error)}, status=400)
        except Exception as error:
            self._send_json({"error": str(error)}, status=500)

    def _read_body(self) -> bytes:
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            raise ValueError("Content-Length is required")
        length = int(raw_length)
        if length < 0 or length > MAX_BODY_SIZE:
            raise ValueError("Request body is too large")
        body = self.rfile.read(length)
        if len(body) != length:
            raise ValueError("Incomplete request body; nothing was saved")
        return body

    def _read_json(self) -> dict[str, object]:
        body = self._read_body()
        payload = json.loads(body.decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("JSON body must be an object")
        return payload

    def _send_json(self, payload: object, status: int = 200) -> None:
        body = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if status == 503:
            self.send_header("Retry-After", "2")
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(
        self,
        body: bytes,
        content_type: str,
        status: int = 200,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)


def viewer_is_already_running() -> bool:
    return probe_existing_viewer(BASE_URL, PROJECT_ROOT) == "same"


def main() -> int:
    ensure_speaker_archive()
    handler = partial(ViewerRequestHandler, directory=str(PROJECT_ROOT))
    try:
        server = WorkshopHTTPServer((HOST, PORT), handler)
        server.workspace_identity = workspace_id(PROJECT_ROOT)
    except OSError as error:
        if viewer_is_already_running():
            if os.environ.get("SSV_NO_BROWSER") != "1":
                webbrowser.open(APP_URL)
            print("Shiny Scenario Workshop is already running from this folder.")
            return 0
        print(f"Could not start Shiny Scenario Workshop on port {PORT}: {error}")
        print("The port may belong to another app, an older workshop, or another folder.")
        print("No process was stopped. Do not close an exporting workshop.")
        print("To use another port in cmd: set SSV_PORT=8001 then run start-viewer.cmd.")
        print("The game userscript's local URLs must use the same port.")
        return 1

    print(f"Shiny Scenario Workshop: {APP_URL}")
    print("Press Ctrl+C to stop the local app.")
    if os.environ.get("SSV_NO_BROWSER") != "1":
        Timer(0.4, lambda: webbrowser.open(APP_URL)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShiny Scenario Workshop stopped.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
