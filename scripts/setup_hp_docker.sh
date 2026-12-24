#!/usr/bin/env bash
# PersonalServer — HP / Mint Laptop Capabilities & Dedicated Docker ext4 Volume Setup
# Run once with sudo:  sudo bash /mnt/DATA/PersonalServer/scripts/setup_hp_docker.sh
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
    echo "Please run with sudo: sudo bash $0"
    exit 1
fi

TARGET_USER="${SUDO_USER:-arnav}"
HDD_MOUNT="/mnt/DATA"
DOCKER_IMG="${HDD_MOUNT}/personalserver-docker.img"
DOCKER_MNT="/mnt/ps-docker"
IMG_SIZE_GB="${PS_DOCKER_SIZE_GB:-50}"

echo "=== 1. Installing Docker, Compose, FFmpeg, Node.js, ADB ==="
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y \
    docker.io \
    docker-compose-v2 \
    ffmpeg \
    nodejs \
    npm \
    adb \
    e2fsprogs

echo "=== 2. Creating dedicated ${IMG_SIZE_GB}G sparse ext4 volume for Docker on HDD ==="
# /mnt/DATA is NTFS (fuseblk), so a sparse ext4 loopback image gives Docker native overlay2
# while keeping all images, containers, and volumes off the small 31G SSD (/).
if [ ! -f "$DOCKER_IMG" ]; then
    truncate -s "${IMG_SIZE_GB}G" "$DOCKER_IMG"
    mkfs.ext4 -F -L ps-docker "$DOCKER_IMG"
fi

mkdir -p "$DOCKER_MNT"
if ! mountpoint -q "$DOCKER_MNT"; then
    mount -o loop "$DOCKER_IMG" "$DOCKER_MNT"
fi

if ! grep -q "$DOCKER_IMG" /etc/fstab; then
    echo "${DOCKER_IMG} ${DOCKER_MNT} ext4 loop,nofail,x-systemd.requires-mounts-for=${HDD_MOUNT} 0 0" >> /etc/fstab
fi

mkdir -p "${DOCKER_MNT}/docker-root" "${HDD_MOUNT}/personalserver-volumes" "${HDD_MOUNT}/personalserver-media"
chown -R "${TARGET_USER}:${TARGET_USER}" "${HDD_MOUNT}/personalserver-volumes" "${HDD_MOUNT}/personalserver-media" || true

echo "=== 3. Configuring Docker daemon data-root -> ${DOCKER_MNT}/docker-root ==="
mkdir -p /etc/docker
cat > /etc/docker/daemon.json <<EOF
{
  "data-root": "${DOCKER_MNT}/docker-root",
  "storage-driver": "overlay2",
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "10m",
    "max-file": "3"
  }
}
EOF

usermod -aG docker "$TARGET_USER"
systemctl enable --now docker
systemctl restart docker

echo "=== 4. Verifying Docker root & storage driver ==="
docker info --format 'Docker Root Dir: {{.DockerRootDir}} | Driver: {{.Driver}}'
echo "=== DONE! Log out/in (or run 'newgrp docker') so ${TARGET_USER} can run docker without sudo. ==="
