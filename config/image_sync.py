"""Cluster Image Replication Helper (Docker -> Tarball -> Peer Nodes / udocker).

Exports locally built Docker images to /mnt/DATA/personalserver-images/<slug>.tar.gz
and replicates them to peer nodes over Tailscale SSH/SCP. On Android/Termux nodes
with udocker, loads the image tarball so it is ready locally without re-pulling.

NOTE: Running an x86_64 (amd64) image on arm64 Android requires either building
with `linux/arm64` (docker buildx + QEMU) or native Python/source execution.
"""

import re
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, List

IMAGE_EXPORT_DIR = Path("/mnt/DATA/personalserver-images")


def _slug(ref: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]+", "_", (ref or "").strip()).strip("_") or "image"


def export_docker_image(image_ref: str) -> Dict[str, Any]:
    if not shutil.which("docker"):
        return {"ok": False, "error": "docker not available on this node"}
    IMAGE_EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = IMAGE_EXPORT_DIR / f"{_slug(image_ref)}.tar"
    proc = subprocess.run(
        ["docker", "save", "-o", str(out_path), image_ref],
        capture_output=True, text=True, timeout=300,
    )
    if proc.returncode != 0 or not out_path.is_file():
        return {"ok": False, "error": proc.stderr.strip() or proc.stdout.strip() or "docker save failed"}
    return {
        "ok": True,
        "image_ref": image_ref,
        "tar_path": str(out_path),
        "size_mb": round(out_path.stat().st_size / (1024 * 1024), 2),
    }


def sync_image_to_peers(image_ref: str, peers: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Export image once on build host and replicate to each peer via scp/ssh."""
    exported = export_docker_image(image_ref)
    if not exported.get("ok"):
        return {"success": False, **exported}

    tar_path = exported["tar_path"]
    filename = Path(tar_path).name
    results = []
    for peer in peers:
        host = str(peer.get("ip") or "").strip()
        port = str(peer.get("ssh_port") or 8022)
        user = str(peer.get("user") or "").strip()
        target = f"{user}@{host}" if user else host
        if not host:
            continue
        remote_path = f"~/PersonalServer/storage/images/{filename}"
        scp_cmd = [
            "scp", "-P", port, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no",
            tar_path, f"{target}:{remote_path}",
        ]
        scp_proc = subprocess.run(scp_cmd, capture_output=True, text=True, timeout=300)
        if scp_proc.returncode != 0:
            results.append({"peer": host, "ok": False, "error": scp_proc.stderr.strip() or "scp failed"})
            continue

        # Attempt udocker load on Android/Termux nodes
        load_cmd = [
            "ssh", "-p", port, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no",
            target, f"command -v udocker >/dev/null 2>&1 && udocker load -i {remote_path} || echo CACHED_ONLY",
        ]
        load_proc = subprocess.run(load_cmd, capture_output=True, text=True, timeout=300)
        results.append({
            "peer": host,
            "ok": True,
            "remote_path": remote_path,
            "udocker_load": (load_proc.stdout or load_proc.stderr).strip()[:200],
        })

    return {
        "success": True,
        "image_ref": image_ref,
        "size_mb": exported["size_mb"],
        "tar_path": tar_path,
        "arch_warning": "HP builds linux/amd64 by default. For arm64 Android execution, cross-build linux/arm64 (buildx + QEMU) or deploy native Python.",
        "results": results,
    }
