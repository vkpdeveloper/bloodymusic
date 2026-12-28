# Source this before using the Blood CLI.
export PATH="$HOME/.blood/bin:$PATH"
if [ "$(uname -s)" = Linux ] && [ -x "$HOME/.local/share/earbleed/bin/blood-cc" ]; then
    export BLOOD_CC="${BLOOD_CC:-$HOME/.local/share/earbleed/bin/blood-cc}"
fi
