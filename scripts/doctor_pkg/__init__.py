"""PersonalServer Diagnostic Engine (Doctor) modular OOP package."""

from scripts.doctor_pkg.checks_mixin import DoctorChecksMixin
from scripts.doctor_pkg.recovery_mixin import DoctorRecoveryMixin
from scripts.doctor_pkg.utils import (
    CircuitBreaker,
    RecoveryLock,
    check_process_alive,
    check_tcp_port,
    find_untracked_process,
    http_get_json,
    inspect_pid_file,
    is_termux_environment,
    run_cmd_safe,
    safe_terminate_process,
    spawn_background_process,
)

__all__ = [
    "DoctorChecksMixin",
    "DoctorRecoveryMixin",
    "RecoveryLock",
    "CircuitBreaker",
    "run_cmd_safe",
    "check_tcp_port",
    "is_termux_environment",
    "http_get_json",
    "check_process_alive",
    "inspect_pid_file",
    "find_untracked_process",
    "safe_terminate_process",
    "spawn_background_process",
]
