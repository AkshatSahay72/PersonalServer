#!/usr/bin/env bash
# ==============================================================================
# PersonalServer - Unified Diagnostic & Recovery Engine (Termux / Linux Wrapper)
# ==============================================================================
set -e

BASE_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Detect python executable (prefer python3, fallback to python)
if command -v python3 >/dev/null 2>&1; then
    PYTHON_BIN="python3"
elif command -v python >/dev/null 2>&1; then
    PYTHON_BIN="python"
else
    echo "Error: Python 3 is required but neither 'python3' nor 'python' was found on PATH." >&2
    exit 2
fi

# Shorthand: scripts/doctor.sh pair <node-alias> [pair_port] [code] [--connect-port <port>]
if [ "${1:-}" = "pair" ]; then
    shift
    exec "$PYTHON_BIN" "$BASE_DIR/scripts/adb_remote.py" pair "$@"
fi

# Convert convenience subcommands (fix, repair, recover, adb-fix) to CLI flags
ARGS=()
RUN_ADB_FIX=0
ADB_ONLY=0
IS_DRY_RUN=0
for arg in "$@"; do
    case "$arg" in
        fix|repair|recover)
            ARGS+=("--repair")
            RUN_ADB_FIX=1
            ;;
        --repair)
            ARGS+=("$arg")
            RUN_ADB_FIX=1
            ;;
        adb-fix|--adb-fix)
            RUN_ADB_FIX=1
            ADB_ONLY=1
            ;;
        --no-adb-fix)
            RUN_ADB_FIX=0
            ;;
        dry-run|--dry-run)
            ARGS+=("--dry-run")
            IS_DRY_RUN=1
            ;;
        watchdog)
            ARGS+=("--watchdog")
            ;;
        *)
            ARGS+=("$arg")
            ;;
    esac
done

EXIT_CODE=0
set +e
if [ "$ADB_ONLY" -eq 0 ]; then
    "$PYTHON_BIN" "$BASE_DIR/scripts/doctor.py" "${ARGS[@]}"
    EXIT_CODE=$?
fi

# Run wireless Tailscale ADB self-heal when repairing (on hosts with adb + adb_nodes.json)
if [ "$RUN_ADB_FIX" -eq 1 ] && [ "$IS_DRY_RUN" -eq 0 ]; then
    if [ -f "$BASE_DIR/scripts/adb_remote.py" ] && [ -f "$BASE_DIR/config/adb_nodes.json" ] && command -v adb >/dev/null 2>&1; then
        echo ""
        echo "[ADB FIX] Running scripts/adb_remote.py repair..."
        "$PYTHON_BIN" "$BASE_DIR/scripts/adb_remote.py" repair
        ADB_RC=$?
        if [ "$EXIT_CODE" -eq 0 ] && [ "$ADB_RC" -ne 0 ]; then
            EXIT_CODE=$ADB_RC
        fi
    elif [ "$ADB_ONLY" -eq 1 ]; then
        echo "[ADB FIX] Skipped: requires adb on PATH and config/adb_nodes.json." >&2
    fi
fi

exit $EXIT_CODE
