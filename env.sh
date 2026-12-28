# Source this before using the Blood CLI.
export PATH="$HOME/.blood/bin:$PATH"
# Debian and Ubuntu keep Clang 19 out of PATH.
if [ -d /usr/lib/llvm-19/bin ]; then export PATH="/usr/lib/llvm-19/bin:$PATH"; fi
# Blood's own default leaves most cores idle.
export BLOOD_JOBS="${BLOOD_JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || nproc)}"
