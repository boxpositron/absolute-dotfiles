# Linux servers are tmux first: an interactive shell there lands in tmux, in the
# session "main", or in a new session when another terminal already shows "main".
# Detaching or ending tmux ends the shell; when tmux cannot start, the shell stays.
# Skipped inside tmux, for `zsh -c`/`-lic` commands (omo-sessions starts panes so),
# without a terminal, in agents' shells and editors' terminals, and with NO_TMUX=1
# (e.g. `ssh -t <server> NO_TMUX=1 zsh -l`).
if [[ $OSTYPE == linux* && -o interactive && -z $TMUX && -z $NO_TMUX && -z $ZSH_EXECUTION_STRING && -t 0 && -t 1 &&
      -z $PI_CODING_AGENT && -z $CLAUDECODE && -z $VSCODE_PID && -z $INSIDE_EMACS ]] && (( $+commands[tmux] )); then
    if [[ -n $(tmux list-clients -t '=main' 2>/dev/null) ]]; then
        tmux new-session && exit
    else
        tmux new-session -A -s main && exit
    fi
fi

# If you come from bash you might have to change your $PATH.
# export PATH=$HOME/bin:/usr/local/bin:$PATH

# Enable 256 colors
# export TERM="xterm-256color"


# Path to your oh-my-zsh installation.
export ZSH="$HOME/.oh-my-zsh"

# Set name of the theme to load --- if set to "random", it will
# load a random theme each time oh-my-zsh is loaded, in which case,
# to know which specific one was loaded, run: echo $RANDOM_THEME
# See https://github.com/ohmyzsh/ohmyzsh/wiki/Themes
# ZSH_THEME="robbyrussell"
# ZSH_THEME="powerlevel9k/powerlevel9k"
ZSH_THEME="agnoster"

# Set list of themes to pick from when loading at random
# Setting this variable when ZSH_THEME=random will cause zsh to load
# a theme from this variable instead of looking in ~/.oh-my-zsh/themes/
# If set to an empty array, this variable will have no effect.
# ZSH_THEME_RANDOM_CANDIDATES=( "robbyrussell" "agnoster" )

# Uncomment the following line to use hyphen-insensitive completion.
# Case-sensitive completion must be off. _ and - will be interchangeable.
# HYPHEN_INSENSITIVE="true"

# Uncomment the following line to disable bi-weekly auto-update checks.
# DISABLE_AUTO_UPDATE="true"

# Uncomment the following line to automatically update without prompting.
DISABLE_UPDATE_PROMPT="true"

# Uncomment the following line to change how often to auto-update (in days).
# export UPDATE_ZSH_DAYS=13

# Uncomment the following line if pasting URLs and other text is messed up.
# DISABLE_MAGIC_FUNCTIONS=true

# Uncomment the following line to disable colors in ls.
# DISABLE_LS_COLORS="true"

# Uncomment the following line to disable auto-setting terminal title.
# DISABLE_AUTO_TITLE="true"

# Uncomment the following line to enable command auto-correction.
# ENABLE_CORRECTION="true"

# Uncomment the following line to display red dots whilst waiting for completion.
COMPLETION_WAITING_DOTS="true"

# Uncomment the following line if you want to disable marking untracked files
# under VCS as dirty. This makes repository status check for large repositories
# much, much faster.
# DISABLE_UNTRACKED_FILES_DIRTY="true"

# Uncomment the following line if you want to change the command execution time
# stamp shown in the history command output.
# You can set one of the optional three formats:
# "mm/dd/yyyy"|"dd.mm.yyyy"|"yyyy-mm-dd"
# or set a custom format using the strftime function format specifications,
# see 'man strftime' for details.
# HIST_STAMPS="mm/dd/yyyy"

# Would you like to use another custom folder than $ZSH/custom?
# ZSH_CUSTOM=/path/to/new-custom-folder

# Which plugins would you like to load?
# Standard plugins can be found in ~/.oh-my-zsh/plugins/*
# Custom plugins may be added to ~/.oh-my-zsh/custom/plugins/
# Example format: plugins=(rails git textmate ruby lighthouse)
# Add wisely, as too many plugins slow down shell startup.
plugins=(git asdf)

# Completion folders go in before oh-my-zsh, so its compinit is the only one.
# A compinit after each (Poetry's, Docker Desktop's) saw a different fpath and
# rebuilt the completion dump on every start.
# Poetry
fpath+=~/.zfunc
# The following lines have been added by Docker Desktop to enable Docker CLI completions.
fpath=($HOME/.docker/completions $fpath)
# End of Docker CLI completions

# compinit binds its completion keys (^Xh, ^Xa, Esc-, ...) into the keymap in use,
# and zsh starts in vi mode when $EDITOR is nvim. oh-my-zsh switches to emacs
# keys after its compinit, so switch first or those bindings are lost.
bindkey -e

source $ZSH/oh-my-zsh.sh

# User configuration

# export MANPATH="/usr/local/man:$MANPATH"

# You may need to manually set your language environment
# export LANG=en_US.UTF-8

# Preferred editor for local and remote sessions
if [[ -n $SSH_CONNECTION ]]; then
  export EDITOR='vim'
else
  export EDITOR='nvim'
fi

# Clear mouse-reporting modes left on by an unclean SSH/tmux disconnect
# (they otherwise spam escape codes on every mouse move). Runs at each prompt.
# Bracketed-paste (?2004) is intentionally omitted: zsh re-asserts it per prompt.
_reset_mouse_modes() { print -n '\e[?1000l\e[?1002l\e[?1003l\e[?1006l' }
autoload -Uz add-zsh-hook
add-zsh-hook precmd _reset_mouse_modes

# omo has quit in this tmux pane when its shell is back at a prompt while the pane still carries omo's state and no
# job is suspended (Ctrl+Z leaves omo running): omo-status then forgets that state and names the window and its Herdr
# tab after tmux's numbering, <session>-<window>:<pane>.
_omo_quit() {
  [[ -n $TMUX_PANE && ${#jobstates} -eq 0 ]] || return 0
  [[ -n $(tmux show-options -pqv -t "$TMUX_PANE" @omo_state 2>/dev/null) ]] || return 0
  "$HOME/.local/bin/omo-status" quit "$TMUX_PANE" >/dev/null 2>&1 &!
}
add-zsh-hook precmd _omo_quit

# Compilation flags
# export ARCHFLAGS="-arch x86_64"

# Set personal aliases, overriding those provided by oh-my-zsh libs,zsh
# plugins, and themes. Aliases can be placed here, though oh-my-zsh
# users are encouraged to define aliases within the ZSH_CUSTOM folder.
# For a full list of active aliases, run `alias`.
#
# Example aliases
# alias zshconfig="mate ~/.zshrc"
# alias ohmyzsh="mate ~/.oh-my-zsh"
export PATH="/usr/local/opt/ncurses/bin:$PATH"

# Go Setup
export PATH="/usr/local/go/bin:$PATH"

# Flutter Setup

export PATH="$HOME/fvm/default/bin:$PATH"

# Act Setup

export PATH="$HOME/bin:$PATH"

###-tns-completion-start-###
if [ -f "$HOME/.tnsrc" ]; then
  source "$HOME/.tnsrc"
fi
###-tns-completion-end-###

# aliases for extra commands

alias nmap='grc nmap'
alias ping='grc ping'

# Check if eza is installed

if [ -x "$(command -v eza)" ]; then
    alias ls='eza -a --color=always --group-directories-first --icons'  #my preferred listing
    alias la='eza -a --color=always --group-directories-first --icons'  # all files and dirs
    alias ll='eza -l --color=always --group-directories-first --icons'  # long format
    alias lt='eza -aT --color=always --group-directories-first --icons' # tree 
    alias l.='eza -a --icons | egrep "^\."'
else
    echo "eza is not installed. Please install it to use the custom ls commands."
fi

# Check if bat is installed

if [ -x "$(command -v bat)" ]; then
    alias cat="bat --theme=\$(defaults read -globalDomain AppleInterfaceStyle &> /dev/null && echo ansi || echo base16)"
else

    if [ -x "$(command -v batcat)" ]; then
        alias cat="batcat"
    else
        echo "bat is not installed. Please install it to use the custom cat command."
    fi
fi

# alias vim to neovim
alias vim='nvim'


# [[ -s "/etc/grc.zsh" ]] && source /etc/grc.zsh

# pnpm
export PNPM_HOME="$HOME/Library/pnpm"
export PATH="$PNPM_HOME:$PATH"
alias pn=pnpm
# pnpm end

# Initiate cargo
if [ -d "$HOME/.cargo" ] ; then
    . "$HOME/.cargo/env"
fi


# Curl Setup
if [ -d "/opt/homebrew/opt/curl" ] ; then
    export LDFLAGS="-L/opt/homebrew/opt/curl/lib"
    export CPPFLAGS="-I/opt/homebrew/opt/curl/include"
fi


# Android setup
if [ -d "$HOME/Library/Android/sdk" ] ; then
    export ANDROID_HOME=$HOME/Library/Android/sdk
    export PATH=$PATH:$ANDROID_HOME/platform-tools
fi

if [ -d "$HOME/.local/bin" ] ; then
    PATH="$HOME/.local/bin:$PATH"
fi

_exists() {
    command -v "$1" >/dev/null 2>&1
}

# _cached_source <name> <binary> <command...>: sources what the command prints
# from a copy in ~/.cache/zsh/<name>.zsh, so a tool's init script costs a file
# read instead of a process per shell. The copy is written again when <binary>
# resolves to another file or a newer one, as after an upgrade.
_cached_source() {
    local name=$1 bin=${commands[$2]:A} first
    local cache=${XDG_CACHE_HOME:-$HOME/.cache}/zsh/$name.zsh
    shift 2
    [[ -n $bin ]] || return 1
    [[ -r $cache ]] && read -r first < $cache
    if [[ $first != "# $bin" || $bin -nt $cache ]]; then
        mkdir -p ${cache:h}
        if ! { print -r -- "# $bin"; "$@" } >| $cache.$$ 2>/dev/null; then
            rm -f $cache.$$
            return 1
        fi
        mv -f $cache.$$ $cache
    fi
    source $cache
}

# TMUX  + FZF Setup Start
#

# Print session names of the running tmux server, one per line. Prints nothing
# and returns 1 when no server is up, so callers and completion fail cleanly.
function _tmux_sessions_raw() {
    tmux list-sessions -F '#S' 2>/dev/null
}

# tml [prefix]: list tmux sessions, optionally only those starting with prefix.
function tml() {
    if ! _exists tmux; then
        echo "tml: tmux is not installed" >&2
        return 127
    fi
    local sessions
    sessions=$(_tmux_sessions_raw)
    if [[ -z $sessions ]]; then
        echo "tml: no tmux server running (start one with: tma <name>)" >&2
        return 1
    fi
    if [[ -n $1 ]]; then
        sessions=$(print -r -- "$sessions" | grep -- "^$1")
        [[ -z $sessions ]] && { echo "tml: no session matches '$1'" >&2; return 1; }
    fi
    print -r -- "$sessions"
}


function tmx(){
    current_session=$(tmux display-message -p '#S')  # Get current session name
    next_session=$(tmux list-sessions | grep -v "^$current_session" | head -n1 | cut -d: -f1)

    if [ -n "$next_session" ]; then
        tmux switch-client -t "$next_session"  # Switch to next session
        tmux kill-session -t "$current_session"  # Kill the current session
    else
        tmux kill-session -t "$current_session"  # Kill the session if no others exist
    fi
}

# tma [session]: attach to a tmux session. With no argument, pick one with fzf.
# Inside tmux it switches the client instead of nesting. If no server is up,
# it starts a new session (named after the argument, or the current directory).
function tma() {
    if ! _exists tmux; then
        echo "tma: tmux is not installed" >&2
        return 127
    fi

    local target="$1"

    if [[ -z $(_tmux_sessions_raw) ]]; then
        target="${target:-${PWD:t}}"
        echo "tma: no tmux server running, starting new session '$target'" >&2
        tmux new-session -s "$target"
        return
    fi

    if [[ -z $target ]]; then
        target=$(_tmux_sessions_raw | fzf --reverse --prompt="tma> ") || return 1
    elif ! tmux has-session -t "=$target" 2>/dev/null; then
        echo "tma: no session named '$target'. Running sessions:" >&2
        _tmux_sessions_raw | sed 's/^/  /' >&2
        return 1
    fi

    if [[ -n $TMUX ]]; then
        tmux switch-client -t "=$target"
    else
        tmux attach-session -t "=$target"
    fi
}

function get_tmn_recommendation() {
    # Get the list of directories in the current directory
    list_of_directories_in_current_directory=$(ls -d */ | sed 's/\/$//')

    # Return the list of directories as newline-separated strings
    for dir in $list_of_directories_in_current_directory; do
        echo $dir
    done
}


function tmn() {

   
    # If no argument is passed, get the recommendations and show them with fzf

    if [ -z "$1" ]; then
        random_tag_name=$(date +%s)
        tmux new -s $(get_tmn_recommendation | fzf) | title $("Workspace - $random_tag_name")
        return
    fi

    TMUX= tmux new-session -d -s $1 
}

_fzf_complete_tma() {
  _fzf_complete --reverse --prompt="tma> " -- "$@" < <(_tmux_sessions_raw)
}

_fzf_complete_tmn() {
  _fzf_complete --multi --reverse --prompt="tmn> " -- "$@" < <( get_tmn_recommendation )
}

# Setup Flutter


export PATH="$HOME/.pub-cache/bin:$PATH"

export GEM_HOME=$HOME/.gem
export PATH=$GEM_HOME/bin:$PATH
export PATH=$HOME/flutter/bin:$PATH

export XDG_CONFIG_HOME="$HOME/.config"

# Load OpenAI Secrets if it exists
# .config/openai/setup.sh

if [ -f "$HOME/.config/openai/setup.sh" ]; then
    source "$HOME/.config/openai/setup.sh"
fi

PATH="$HOME/perl5/bin${PATH:+:${PATH}}"; export PATH;
PERL5LIB="$HOME/perl5/lib/perl5${PERL5LIB:+:${PERL5LIB}}"; export PERL5LIB;
PERL_LOCAL_LIB_ROOT="$HOME/perl5${PERL_LOCAL_LIB_ROOT:+:${PERL_LOCAL_LIB_ROOT}}"; export PERL_LOCAL_LIB_ROOT;
PERL_MB_OPT="--install_base \"$HOME/perl5\""; export PERL_MB_OPT;
PERL_MM_OPT="INSTALL_BASE=$HOME/perl5"; export PERL_MM_OPT;


## [Completion]
## Completion scripts setup. Remove the following line to uninstall
[[ -f $HOME/.dart-cli-completion/zsh-config.zsh ]] && . $HOME/.dart-cli-completion/zsh-config.zsh || true

## Setup fzf
[[ -f ~/.fzf.zsh  ]] && _cached_source fzf fzf fzf --zsh
## [/Completion]

# Init Starship
export STARSHIP_CONFIG="$HOME/.config/starship.toml"
_cached_source starship starship starship init zsh --print-full-init

# Pyenv Virtualenv init
export PYENV_ROOT="$HOME/.pyenv"
[[ -d $PYENV_ROOT/bin ]] && export PATH="$PYENV_ROOT/bin:$PATH"

# --no-rehash: rebuilding the shims took 0.25 s per shell. pyenv rebuilds them
# itself after installing a Python or a package.
_cached_source pyenv-init pyenv pyenv init - --no-rehash zsh
_cached_source pyenv-virtualenv-init pyenv-virtualenv-init pyenv virtualenv-init -

if [ -d "/opt/homebrew/share/zsh-syntax-highlighting" ]; then
    source /opt/homebrew/share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh
fi

# Handle neovim if built from source
if [ -d "$HOME/neovim/bin" ]; then
    export PATH="$HOME/neovim/bin:$PATH"
fi

[ -f "$HOME/.deno/env" ] && . "$HOME/.deno/env"

export NVM_DIR="$HOME/.config/nvm"
# Sourcing nvm.sh took ~0.4 s per shell, nearly all of it `nvm use default`. Put
# the default Node (alias/default, newest installed match) on PATH the way
# `nvm use` does, and load nvm itself the first time it's needed. An alias this
# can't match (lts/*, node) loads nvm as before.
_nvm_load() { . "$NVM_DIR/nvm.sh" --no-use; }
_nvm_use_default() {
    local want
    [[ -r $NVM_DIR/alias/default ]] || return 1
    want=$(<$NVM_DIR/alias/default)
    want=${want#v}
    local -a found=($NVM_DIR/versions/node/v$want(N/) $NVM_DIR/versions/node/v$want.*(N/n))
    (( $#found )) || return 1
    export NVM_BIN=$found[-1]/bin NVM_INC=$found[-1]/include/node NVM_CD_FLAGS=-q
    # Like nvm: an nvm entry already there (inherited from a parent shell) is
    # swapped in place, else the new one goes first.
    local -i i=${path[(i)$NVM_DIR/versions/node/*/bin]}
    (( i <= $#path )) && path[i]=$NVM_BIN || path=($NVM_BIN $path)
    if [[ -n $MANPATH ]]; then
        local -a man=(${(s.:.)MANPATH})
        i=${man[(i)$NVM_DIR/versions/node/*/share/man]}
        (( i <= $#man )) && man[i]=$found[-1]/share/man || man=($found[-1]/share/man $man)
        export MANPATH=${(j.:.)man}
    fi
    return 0
}
if [[ -s $NVM_DIR/nvm.sh ]]; then
    if _nvm_use_default; then
        nvm() { unset -f nvm; _nvm_load; nvm "$@"; }
    else
        . "$NVM_DIR/nvm.sh"
    fi
fi
unset -f _nvm_use_default
if [[ -s $NVM_DIR/bash_completion ]]; then
    . "$NVM_DIR/bash_completion"
    # Its completions call nvm's own functions, so they load nvm first.
    functions[__nvm_complete]=$functions[__nvm]
    __nvm() { (( $+functions[nvm_ls] )) || _nvm_load; __nvm_complete "$@"; }
fi

# direnv setup
# Empty log format silences direnv's "loading .envrc" / "export +VAR" chatter
# on every cd. Errors still print (direnv uses a fixed format for those).
export DIRENV_LOG_FORMAT=''
_cached_source direnv direnv direnv hook zsh

# bun completions
[ -s "$HOME/.bun/_bun" ] && source "$HOME/.bun/_bun"

# bun
export BUN_INSTALL="$HOME/.bun"
export PATH="$BUN_INSTALL/bin:$PATH"

# opencode
export PATH=$HOME/.opencode/bin:$PATH

_cached_source zoxide zoxide zoxide init zsh

# Added by LM Studio CLI (lms)
export PATH="$PATH:$HOME/.cache/lm-studio/bin"
# End of LM Studio CLI section

# Tab completion for tma/tml: offer running tmux sessions with window counts.
# Registered after the last compinit so it is not discarded by a re-init.
_tmux_session_names() {
    local -a sessions
    sessions=(${(f)"$(tmux list-sessions -F '#S:#{session_windows} windows#{?session_attached, (attached),}' 2>/dev/null)"})
    if (( ! $#sessions )); then
        _message 'no tmux server running'
        return 1
    fi
    _describe -t tmux-sessions 'tmux session' sessions
}
compdef '_arguments "1:tmux session:_tmux_session_names"' tma tml
zstyle ':completion:*:*:(tma|tml):*:messages' format '%F{yellow}%d%f'

sshm() { TERM=xterm-256color command sshm "$@"; }

_cached_source sshm sshm sshm completion zsh

# `owt cd` jumps into an owt workspace. A script cannot change this shell's
# directory, so owt prints the path and this wrapper does the cd.
owt() {
    if [[ "$1" == cd ]]; then
        local dir
        dir="$(command owt "$@")" && cd "$dir"
    else
        command owt "$@"
    fi
}
(( $+commands[owt] )) && _cached_source owt owt command owt completion zsh

# 1Password's SSH agent on macOS; servers keep the agent their SSH session forwards, if any.
[[ $OSTYPE == darwin* ]] && export SSH_AUTH_SOCK=~/Library/Group\ Containers/2BUA8C4S2C.com.1password/t/agent.sock

# Connect to the dev server ($FS_HOST) over mosh instead of ssh. Mosh is UDP with no TCP
# flow to reset, so it rides through Starlink/hotspot IP changes, laptop sleep
# and unlimited idle. tmux keeps the work alive server-side regardless.
# Pass a session name to target a specific one, e.g. `fs 0`.
# FS_HOST, FS_SHARE and FS_SHARE_REMOTE are set in ~/.zshrc.local, outside this repository.
function fs() {
    local session="${1:-main}"
    mosh "${FS_HOST:?set FS_HOST in ~/.zshrc.local}" -- tmux new-session -A -s "$session"
}

# Send the clipboard image to the dev server's agents. Saves it into the
# Mutagen-synced share ($FS_SHARE here, $FS_SHARE_REMOTE on the server),
# waits for it to reach the server, then copies the server path to paste into chat.
function fsimg() {
    local share="${FS_SHARE:?set FS_SHARE in ~/.zshrc.local}"
    local remote="${FS_SHARE_REMOTE:?set FS_SHARE_REMOTE in ~/.zshrc.local}"
    local name="clip-$(date +%Y%m%d-%H%M%S).png"
    pngpaste "$share/$name" || return 1
    echo "uploading $name..."
    if ! mutagen sync flush fs-share >/dev/null; then
        echo "warning: sync flush failed, the file may not be on the server yet" >&2
    fi
    printf '%s/%s' "$remote" "$name" | pbcopy
    echo "path copied: $remote/$name"
}
export PATH=$PATH:$HOME/.maestro/bin

# This machine's private settings (hosts, paths), kept out of this repository.
if [[ -r ~/.zshrc.local ]]; then
    source ~/.zshrc.local
fi

# Added by LM Studio CLI (lms)
export PATH="$PATH:$HOME/.cache/lm-studio/bin"
# End of LM Studio CLI section

