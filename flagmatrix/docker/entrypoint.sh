#!/usr/bin/env bash
# FlagMatrix all-in-one entrypoint.
#   (no args) | server  -> Safe Shim (Java, :4001) + FlagMatrix server (Studio + runner, :4000)
#   shim                -> only the Safe Shim
#   anything else       -> the flagmatrix CLI, e.g. `docker run saadsurve1702/flagmatrix check --server ...`
set -euo pipefail

SHIM_JAR=/opt/flagmatrix-shim/flagmatrix-shim.jar
JAVA=/opt/flagmatrix-shim/jre/bin/java
JAVA_OPTS=${FLAGMATRIX_SHIM_JAVA_OPTS:--XX:+UseSerialGC -XX:MaxRAMPercentage=25 -XX:TieredStopAtLevel=1 -Xshare:auto -Xlog:cds=off -Xlog:cds+dynamic=off}

start_shim() {
  # shellcheck disable=SC2086
  exec "$JAVA" $JAVA_OPTS -jar "$SHIM_JAR"
}

case "${1:-server}" in
  server) ;;
  shim) start_shim ;;
  *) exec node /opt/flagmatrix/packages/cli/dist/flagmatrix.js "$@" ;;
esac

mkdir -p "${FLAGMATRIX_DATA_DIR:-/data}" 2>/dev/null || true

# shellcheck disable=SC2086
"$JAVA" $JAVA_OPTS -jar "$SHIM_JAR" &
shim_pid=$!
node /opt/flagmatrix/packages/studio/src/server.js &
server_pid=$!

shutdown() { kill -TERM "$shim_pid" "$server_pid" 2>/dev/null || true; }
trap shutdown TERM INT

# If either process exits, stop the other and exit with its status.
set +e
wait -n "$shim_pid" "$server_pid"
status=$?
shutdown
wait
exit "$status"
