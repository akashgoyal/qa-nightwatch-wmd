# Checkpoint storage

The watcher writes its atomic state file under `STATE_DIR` (default `omega/checkpoint/runtime/`). Omega Core stores workflow runs beside that state file. Runtime state is private/ignored; do not commit checkpoint JSON or databases. Configure a persistent volume or directory for long-lived operation. This implementation supports a single watcher process; use a transactional shared store and locking before running multiple replicas.
