# Source this before using the Blood CLI.
export PATH="$HOME/.blood/bin:$PATH"
if [ "$(uname -s)" = Linux ] && [ -x "$HOME/.local/share/earbleed/bin/clang" ]; then
    # Blood reuses compiled code only from a compiler it can identify, so this has to be Clang itself and not a wrapper.
    export BLOOD_CC="${BLOOD_CC:-$(readlink -f "$HOME/.local/share/earbleed/bin/clang")}"
    export CPATH="$HOME/.local/share/earbleed/include"
    export LIBRARY_PATH="$HOME/.local/share/earbleed/lib"
    export LD_LIBRARY_PATH="$HOME/.local/share/earbleed/lib"
fi
