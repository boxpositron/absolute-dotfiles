#!/usr/bin/env bash
# Set up an Ubuntu server (24.04 or newer) from this dotfiles repo, for working
# on it over SSH or mosh with omo, tmux and rootless Docker. Safe to rerun:
# every step checks what is already in place and only does the missing work.
#
#   ./setup-linux.sh                  run every step in order
#   ./setup-linux.sh links services   run only the named steps
#   ./setup-linux.sh --dry-run        show what would change without changing it
#
# Steps: packages docker links shell runtimes ai services ssh firewall
# Run it as the user who works on the machine (with passwordless sudo), not as
# root. Names, tokens and keys for a particular machine never live in this
# repository: the sign-ins listed at the end are done by hand, once.

set -uo pipefail

STEPS="packages docker links shell runtimes ai services ssh firewall"
DOTFILES=$(dirname "$(realpath "${BASH_SOURCE[0]}")")
NVM_DIR=$HOME/.config/nvm
NODE_VERSION=22
# The Mac's versions (Homebrew), and the oldest each may be: the nvim config's plugins need Neovim 0.12
# (nvim-treesitter's main branch), nvim-treesitter builds parsers with tree-sitter 0.26.1 or newer, and
# .zshrc runs `fzf --zsh`, which came in fzf 0.48.
NVIM_VERSION=0.12.6 NVIM_MIN=0.12
FZF_VERSION=0.71.0 FZF_MIN=0.48
TREE_SITTER_VERSION=0.27.2 TREE_SITTER_MIN=0.26.1
NPM_GLOBALS="oh-my-claude-sisyphus"
DRY_RUN=false
export DEBIAN_FRONTEND=noninteractive

APT_PACKAGES="build-essential ca-certificates curl wget gnupg git zsh tmux mosh jq unzip zip ripgrep
fd-find direnv python3 python3-venv python3-pip just uidmap dbus-user-session slirp4netns
ufw unattended-upgrades"
REPO_PACKAGES="gh 1password-cli cloudflared docker-ce docker-ce-cli containerd.io docker-buildx-plugin
docker-compose-plugin docker-ce-rootless-extras"

# Repo paths linked into $HOME, as "source:target" when the target differs.
# Servers use the plugin-free tmux config. The AI configs are linked by
# link-ai-configs.sh in the ai step.
LINKS="
.zshrc
.tmux-server.conf:.tmux.conf
.tmux-server.conf
.rgignore
AGENTS.md
.config/nvim
.config/direnv
.config/starship.toml
.config/systemd/user/tmux.service
.config/systemd/user/docker-prune.service
.config/systemd/user/docker-prune.timer
.config/systemd/user/omo-update.service
.config/systemd/user/omo-update.timer
.config/omo/hooks.json:.omo/agent/hooks.json
.config/omo/keybindings.json:.omo/agent/keybindings.json
.config/omo/extensions/vim-quit.ts:.omo/agent/extensions/vim-quit.ts
.config/omo/extensions/omo-working.ts:.omo/agent/extensions/omo-working.ts
.config/omo/extensions/omo-nice.ts:.omo/agent/extensions/omo-nice.ts
.config/omo/extensions/omo-resurrect.ts:.omo/agent/extensions/omo-resurrect.ts
.config/omo/prompts:.omo/agent/prompts
.config/omo/themes:.omo/agent/themes
"

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '\033[1;33m    ! %s\033[0m\n' "$*" >&2; }
have() { command -v "$1" >/dev/null 2>&1; }

run() {
    if $DRY_RUN; then info "would run: $*"; else "$@"; fi
}

run_remote() {
    local url=$1 script
    shift
    if $DRY_RUN; then
        info "would run the installer from $url $*"
        return 0
    fi
    script=$(curl -fsSL "$url") || return 1
    /bin/bash -c "$script" "$url" "$@"
}

describe() {
    case $1 in
        packages) echo "Ubuntu packages, plus gh, 1Password CLI, cloudflared, Docker, Neovim, fzf, tree-sitter, tea, reoclo and Tailscale" ;;
        docker) echo "Rootless Docker with log rotation" ;;
        links) echo "Dotfile symlinks" ;;
        shell) echo "zsh as the login shell, with oh-my-zsh" ;;
        runtimes) echo "Node (nvm) and Bun" ;;
        ai) echo "omo, Claude Code and their configs" ;;
        services) echo "User services that run without a login, and unattended security upgrades" ;;
        ssh) echo "SSH with keys only, no root login" ;;
        firewall) echo "Incoming traffic only from the tailnet" ;;
    esac
}

missing_packages() {
    local pkg out=""
    for pkg in "$@"; do
        dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q 'ok installed' || out="$out $pkg"
    done
    echo "$out"
}

# A key URL ending in .gpg is already binary; anything else is ASCII-armored, which apt reads as .asc.
add_repo() {
    local name=$1 key_url=$2 line=$3 keyring list=/etc/apt/sources.list.d/$1.list
    if [[ $key_url == *.gpg ]]; then keyring=/etc/apt/keyrings/$name.gpg; else keyring=/etc/apt/keyrings/$name.asc; fi
    if [[ -f $list && -f $keyring ]]; then return 0; fi
    if $DRY_RUN; then
        info "would add the $name apt repository"
        return 0
    fi
    sudo install -d -m 755 /etc/apt/keyrings
    curl -fsSL "$key_url" | sudo tee "$keyring" >/dev/null
    sudo chmod 644 "$keyring"
    echo "${line//KEYRING/$keyring}" | sudo tee "$list" >/dev/null
    info "added the $name apt repository"
}

# The version `$1 --version` prints ("NVIM v0.9.5", "0.44.1 (debian)"), or nothing when $1 is missing.
tool_version() {
    have "$1" || return 0
    "$1" --version 2>/dev/null | sed -nE '1s/^[^0-9]*([0-9]+\.[0-9]+(\.[0-9]+)?).*/\1/p'
}

at_least() {
    [[ $(printf '%s\n%s\n' "$1" "$2" | sort -V | head -1) == "$2" ]]
}

# Ubuntu's own neovim and fzf are older than this repo needs (24.04 ships Neovim 0.9, whose API the plugins outgrew,
# and fzf 0.44), and it has no tree-sitter CLI. Each comes from its own release unless one new enough is installed;
# /usr/local/bin comes before /usr/bin, so an older apt copy left behind is never the one that runs.
install_release_tools() {
    local machine have tmp
    machine=$(uname -m)
    have=$(tool_version nvim)
    if [[ -n $have ]] && at_least "$have" "$NVIM_MIN"; then
        info "Neovim $have already installed"
    elif $DRY_RUN; then
        info "would install Neovim $NVIM_VERSION in /opt/nvim"
    else
        local nvim_arch=$machine
        [[ $machine == aarch64 ]] && nvim_arch=arm64
        tmp=$(mktemp -d)
        curl -fsSL "https://github.com/neovim/neovim/releases/download/v$NVIM_VERSION/nvim-linux-$nvim_arch.tar.gz" | tar -xz -C "$tmp"
        sudo rm -rf /opt/nvim
        sudo mv "$tmp/nvim-linux-$nvim_arch" /opt/nvim
        sudo ln -sfn /opt/nvim/bin/nvim /usr/local/bin/nvim
        rm -rf "$tmp"
        info "installed Neovim $NVIM_VERSION"
    fi
    have=$(tool_version fzf)
    if [[ -n $have ]] && at_least "$have" "$FZF_MIN"; then
        info "fzf $have already installed"
    elif $DRY_RUN; then
        info "would install fzf $FZF_VERSION in /usr/local/bin"
    else
        curl -fsSL "https://github.com/junegunn/fzf/releases/download/v$FZF_VERSION/fzf-$FZF_VERSION-linux_$(dpkg --print-architecture).tar.gz" |
            sudo tar -xz -C /usr/local/bin fzf
        info "installed fzf $FZF_VERSION"
    fi
    have=$(tool_version tree-sitter)
    if [[ -n $have ]] && at_least "$have" "$TREE_SITTER_MIN"; then
        info "tree-sitter $have already installed"
    elif $DRY_RUN; then
        info "would install tree-sitter $TREE_SITTER_VERSION in /usr/local/bin"
    else
        local ts_arch=x64
        [[ $machine == aarch64 ]] && ts_arch=arm64
        tmp=$(mktemp)
        curl -fsSL "https://github.com/tree-sitter/tree-sitter/releases/download/v$TREE_SITTER_VERSION/tree-sitter-linux-$ts_arch.gz" | gunzip >"$tmp"
        sudo install -m 755 "$tmp" /usr/local/bin/tree-sitter
        rm -f "$tmp"
        info "installed tree-sitter $TREE_SITTER_VERSION"
    fi
}

step_packages() {
    local arch codename missing
    arch=$(dpkg --print-architecture)
    codename=$(. /etc/os-release && echo "$VERSION_CODENAME")
    add_repo docker https://download.docker.com/linux/ubuntu/gpg \
        "deb [arch=$arch signed-by=KEYRING] https://download.docker.com/linux/ubuntu $codename stable"
    add_repo github-cli https://cli.github.com/packages/githubcli-archive-keyring.gpg \
        "deb [arch=$arch signed-by=KEYRING] https://cli.github.com/packages stable main"
    add_repo 1password https://downloads.1password.com/linux/keys/1password.asc \
        "deb [arch=$arch signed-by=KEYRING] https://downloads.1password.com/linux/debian/$arch stable main"
    add_repo cloudflared https://pkg.cloudflare.com/cloudflare-main.gpg \
        "deb [signed-by=KEYRING] https://pkg.cloudflare.com/cloudflared any main"
    # shellcheck disable=SC2086 # word splitting turns the lists into arguments
    missing=$(missing_packages $APT_PACKAGES $REPO_PACKAGES)
    if [[ -z ${missing// /} ]]; then
        info "apt packages already installed"
    else
        run sudo apt-get update -qq
        # shellcheck disable=SC2086
        run sudo apt-get install -y -qq $missing
    fi
    mkdir -p "$HOME/.local/bin"
    # Ubuntu ships fd as fdfind.
    if ! have fd && [[ -x /usr/bin/fdfind ]]; then run ln -s /usr/bin/fdfind "$HOME/.local/bin/fd"; fi
    install_release_tools
    if have tea; then
        info "tea already installed"
    else
        local tag
        tag=$(curl -fsSL https://gitea.com/api/v1/repos/gitea/tea/releases/latest | jq -r .tag_name) || return 1
        run curl -fsSL -o "$HOME/.local/bin/tea" "https://dl.gitea.com/tea/${tag#v}/tea-${tag#v}-linux-$arch"
        run chmod +x "$HOME/.local/bin/tea"
    fi
    if have reoclo; then info "reoclo already installed"; else run_remote https://get.reoclo.com/cli; fi
    if have tailscale; then info "Tailscale already installed"; else run_remote https://tailscale.com/install.sh; fi
}

step_docker() {
    if ! have dockerd-rootless-setuptool.sh; then
        if $DRY_RUN; then
            info "would set up rootless Docker once the packages step has installed it"
            return 0
        fi
        warn "docker-ce-rootless-extras is missing: run ./setup-linux.sh packages first"
        return 1
    fi
    # User services, rootless Docker among them, keep running without a login.
    run sudo loginctl enable-linger "$USER"
    # Ubuntu 24.04 and later keep unprivileged user namespaces from programs
    # without an AppArmor profile that allows them; rootlesskit needs one.
    if [[ $(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null) == 1 && ! -f /etc/apparmor.d/usr.bin.rootlesskit ]]; then
        if $DRY_RUN; then
            info "would add an AppArmor profile that lets rootlesskit use user namespaces"
        else
            sudo tee /etc/apparmor.d/usr.bin.rootlesskit >/dev/null <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>

/usr/bin/rootlesskit flags=(unconfined) {
  userns,

  include if exists <local/usr.bin.rootlesskit>
}
PROFILE
            sudo systemctl restart apparmor.service
            info "added the rootlesskit AppArmor profile"
        fi
    fi
    # Only the rootless daemon runs; the system-wide one stays off.
    if systemctl is-enabled --quiet docker.service 2>/dev/null || systemctl is-active --quiet docker.service 2>/dev/null; then
        run sudo systemctl disable --now docker.service docker.socket
    fi
    if [[ -f $HOME/.config/systemd/user/docker.service ]]; then
        info "rootless Docker already installed"
    else
        run dockerd-rootless-setuptool.sh install
    fi
    local conf=$HOME/.config/docker/daemon.json
    if [[ -f $conf ]]; then
        info "Docker daemon.json already there"
    elif $DRY_RUN; then
        info "would write $conf (container logs capped at 3 files of 10 MB)"
    else
        mkdir -p "${conf%/*}"
        printf '{\n  "log-driver": "json-file",\n  "log-opts": { "max-size": "10m", "max-file": "3" }\n}\n' >"$conf"
        systemctl --user restart docker
        info "wrote $conf"
    fi
    if [[ $(docker context show 2>/dev/null) != rootless ]]; then run docker context use rootless; fi
}

BACKUP_DIR=""
KEPT=0

# Links ~/<target> to the repo's <source>, backing up whatever was there.
link() {
    local src=$DOTFILES/$1 dst=$HOME/$2 parent
    if [[ ! -e $src ]]; then
        info "skipped ~/$2 ($1 is not in the repo)"
        return 0
    fi
    if [[ $src -ef $dst ]]; then
        KEPT=$((KEPT + 1))
        return 0
    fi
    if $DRY_RUN; then
        if [[ -e $dst || -L $dst ]]; then
            info "would back up ~/$2 and link it to $1"
        else
            info "would link ~/$2 to $1"
        fi
        return 0
    fi
    parent=$(dirname "$dst")
    mkdir -p "$parent"
    if [[ -e $dst || -L $dst ]]; then
        if [[ -z $BACKUP_DIR ]]; then
            BACKUP_DIR=$HOME/.local/state/dotfiles/backups/$(date +%Y-%m-%dT%H-%M-%S)
        fi
        mkdir -p "$(dirname "$BACKUP_DIR/$2")"
        mv "$dst" "$BACKUP_DIR/$2"
        info "backed up ~/$2 to $BACKUP_DIR/$2"
    fi
    ln -s "$(python3 -c 'import os, sys; print(os.path.relpath(sys.argv[1], os.path.realpath(sys.argv[2])))' "$src" "$parent")" "$dst"
    info "linked ~/$2"
}

step_links() {
    if git -C "$DOTFILES" submodule status .config/nvim | grep -q '^-'; then
        run git -C "$DOTFILES" submodule update --init --recursive .config/nvim
    fi
    local entry script name
    for entry in $LINKS; do
        link "${entry%%:*}" "${entry#*:}"
    done
    for script in "$DOTFILES"/.local/bin/*; do
        name=${script##*/}
        if [[ -x $script ]]; then link ".local/bin/$name" ".local/bin/$name"; fi
    done
    info "$KEPT links already in place"
}

step_shell() {
    if [[ -d $HOME/.oh-my-zsh ]]; then
        info "oh-my-zsh already installed"
    else
        # --keep-zshrc leaves the linked .zshrc alone.
        run_remote https://raw.githubusercontent.com/ohmyzsh/ohmyzsh/master/tools/install.sh --unattended --keep-zshrc
    fi
    if [[ $(getent passwd "$USER" | cut -d: -f7) == */zsh ]]; then
        info "zsh is already the login shell"
    else
        run sudo chsh -s "$(command -v zsh)" "$USER"
    fi
    # Commands that ssh and hc run on the server are non-interactive zsh, which
    # reads only ~/.zshenv: without it they find neither ~/.local/bin nor omo.
    if [[ -f $HOME/.zshenv ]]; then
        info "already have ~/.zshenv"
    elif $DRY_RUN; then
        info "would write ~/.zshenv (PATH and rootless Docker for every zsh)"
    else
        cat >"$HOME/.zshenv" <<'ZSHENV'
# Read by every zsh, including the non-interactive ones that ssh and hc start. Written by setup-linux.sh.
typeset -U path
path=("$HOME/.local/bin" "$HOME/.bun/bin" "$HOME/bin" $path)
export PATH
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DOCKER_HOST="unix://${XDG_RUNTIME_DIR}/docker.sock"
export IMPECCABLE_BROWSER="$HOME/.local/bin/impeccable-browser"
export DIRENV_LOG_FORMAT=''
ZSHENV
        info "wrote ~/.zshenv"
    fi
}

install_node() {
    if [[ -s $NVM_DIR/nvm.sh ]]; then
        info "nvm already installed"
    else
        run git clone --quiet https://github.com/nvm-sh/nvm.git "$NVM_DIR"
        if $DRY_RUN; then
            info "would install Node $NODE_VERSION as the nvm default, plus npm globals: $NPM_GLOBALS"
            return 0
        fi
        git -C "$NVM_DIR" checkout --quiet "$(git -C "$NVM_DIR" describe --abbrev=0 --tags --match 'v[0-9]*' "$(git -C "$NVM_DIR" rev-list --tags --max-count=1)")"
    fi
    # nvm does not work under set -eu, so it gets a subshell of its own.
    (
        set +eu
        # shellcheck source=/dev/null
        . "$NVM_DIR/nvm.sh"
        if nvm which "$NODE_VERSION" >/dev/null 2>&1; then
            info "Node $NODE_VERSION already installed"
        else
            run nvm install "$NODE_VERSION" || exit 1
        fi
        if [[ $(nvm version default) != "$(nvm version "$NODE_VERSION")" ]]; then
            run nvm alias default "$NODE_VERSION" || exit 1
        fi
        nvm use --silent "$NODE_VERSION" >/dev/null 2>&1 || exit 0 # dry run before Node exists
        # omo and other Node scripts also run from services and from ssh or hc
        # commands, which never load nvm; they find Node through these links.
        local bin tool
        bin=$(dirname "$(nvm which "$NODE_VERSION")")
        for tool in node npm npx; do
            if [[ $(readlink "$HOME/.local/bin/$tool") != "$bin/$tool" ]]; then
                run ln -sfn "$bin/$tool" "$HOME/.local/bin/$tool"
            fi
        done
        for pkg in $NPM_GLOBALS; do
            if npm ls -g --depth=0 "$pkg" >/dev/null 2>&1; then
                info "npm $pkg already installed"
            else
                run npm install -g "$pkg" || exit 1
            fi
        done
    )
}

step_runtimes() {
    install_node
    if [[ -x $HOME/.bun/bin/bun ]]; then info "Bun already installed"; else run_remote https://bun.sh/install; fi
}

step_ai() {
    if have omo; then info "omo already installed"; else run bun add -g omo-ai; fi
    if have claude; then
        info "Claude Code already installed"
    else
        run_remote https://claude.ai/install.sh
    fi
    # link-ai-configs.sh needs Node from the runtimes step.
    if [[ ! -s $NVM_DIR/nvm.sh ]]; then
        if $DRY_RUN; then
            info "would link the AI configs once the runtimes step has installed Node"
            return 0
        fi
        warn "Node is missing: run ./setup-linux.sh runtimes first"
        return 1
    fi
    local args=""
    if $DRY_RUN; then args=--dry-run; fi
    (
        set +eu
        # shellcheck source=/dev/null
        . "$NVM_DIR/nvm.sh"
        bash "$DOTFILES/link-ai-configs.sh" $args
    )
}

step_services() {
    run sudo loginctl enable-linger "$USER"
    run systemctl --user daemon-reload
    local unit
    for unit in docker-prune.timer omo-update.timer; do
        if systemctl --user is-enabled --quiet "$unit" 2>/dev/null; then
            info "$unit already enabled"
        else
            run systemctl --user enable --now "$unit"
        fi
    done
    if ! systemctl --user is-enabled --quiet tmux.service 2>/dev/null; then run systemctl --user enable tmux.service; fi
    # Started while another tmux server holds the default socket, tmux.service
    # exits at once and its ExecStop (tmux kill-server) ends that server and
    # every session in it, this script's own when it runs inside tmux.
    if systemctl --user is-active --quiet tmux.service; then
        info "tmux.service already running"
    elif tmux server-info >/dev/null 2>&1; then
        info "tmux.service takes over at the next boot: starting it now would stop the tmux server already running"
    else
        run systemctl --user start tmux.service
    fi
    if systemctl --user is-enabled --quiet tmux-rehome.timer 2>/dev/null; then
        info "tmux-rehome.timer already enabled"
    else
        run "$HOME/.local/bin/tmux-rehome" install
    fi
    # Syncs nothing until ~/.config/omo-memory-sync/remote names the git remote.
    if systemctl --user is-enabled --quiet omo-memory-sync.timer 2>/dev/null; then
        info "omo-memory-sync.timer already enabled"
    else
        run "$HOME/.local/bin/omo-memory-sync" install
    fi
    local auto=/etc/apt/apt.conf.d/20auto-upgrades
    if grep -qs 'Unattended-Upgrade "1"' "$auto"; then
        info "unattended security upgrades already on"
    elif $DRY_RUN; then
        info "would turn on unattended security upgrades"
    else
        printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' | sudo tee "$auto" >/dev/null
        info "turned on unattended security upgrades"
    fi
}

step_ssh() {
    local conf=/etc/ssh/sshd_config.d/00-keys-only.conf
    if ! [[ -s $HOME/.ssh/authorized_keys ]]; then
        warn "$HOME/.ssh/authorized_keys is empty: add your key first, or this would lock you out"
        return 1
    fi
    if [[ -f $conf ]] && grep -q "AllowUsers $USER" "$conf"; then
        info "SSH already takes keys only"
        return 0
    fi
    if $DRY_RUN; then
        info "would write $conf (keys only, no root, only $USER) and restart SSH"
        return 0
    fi
    # Files in sshd_config.d are read in name order and the first value wins, so
    # 00- comes before cloud-init's 50- file that turns passwords back on.
    printf '%s\n' "# Written by setup-linux.sh" "PasswordAuthentication no" "KbdInteractiveAuthentication no" \
        "PermitRootLogin no" "AllowUsers $USER" | sudo tee "$conf" >/dev/null
    sudo sshd -t || { sudo rm -f "$conf"; warn "sshd rejected the change; nothing was applied"; return 1; }
    sudo systemctl restart ssh
    info "SSH now takes keys only, for $USER"
}

step_firewall() {
    if ! ip link show tailscale0 >/dev/null 2>&1; then
        warn "tailscale0 is not up: join the tailnet first (sudo tailscale up), then rerun ./setup-linux.sh firewall"
        warn "the firewall is left as it is, so SSH stays reachable"
        return 1
    fi
    if sudo ufw status | grep -q 'Status: active' && sudo ufw status | grep -q 'on tailscale0'; then
        info "the firewall already lets in only the tailnet"
        return 0
    fi
    run sudo ufw default deny incoming
    run sudo ufw default allow outgoing
    run sudo ufw allow in on tailscale0 comment 'tailnet only'
    run sudo ufw --force enable
}

usage() {
    sed -n '2,/^$/s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
}

main() {
    local arg step status selected="" failed=""
    for arg in "$@"; do
        case $arg in
            -n | --dry-run) DRY_RUN=true ;;
            -h | --help)
                usage
                return 0
                ;;
            -*)
                warn "unknown option: $arg"
                usage
                return 2
                ;;
            *)
                if [[ " $STEPS " != *" $arg "* ]]; then
                    warn "unknown step: $arg (steps: $STEPS)"
                    return 2
                fi
                selected="$selected $arg"
                ;;
        esac
    done
    if [[ $(uname -s) != Linux ]] || ! grep -qs '^ID=ubuntu' /etc/os-release; then
        warn "setup-linux.sh only runs on Ubuntu"
        return 1
    fi
    if [[ $EUID -eq 0 ]]; then
        warn "run setup-linux.sh as the user who works on the machine, not as root"
        return 1
    fi
    if ! sudo -n true 2>/dev/null; then
        warn "setup-linux.sh needs passwordless sudo for $USER"
        return 1
    fi
    if [[ -z $selected ]]; then selected=$STEPS; fi

    export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"
    export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
    if $DRY_RUN; then say "Dry run: nothing will be changed"; fi

    for step in $selected; do
        say "$step: $(describe "$step")"
        # Each step runs in a subshell with errexit so it stops at its first
        # failure. Testing the subshell directly would switch errexit off.
        (
            set -e
            "step_$step"
        )
        status=$?
        if [[ $status -ne 0 ]]; then
            failed="$failed $step"
            warn "$step failed; fix the error above, then rerun ./setup-linux.sh $step"
        fi
    done

    say "Done"
    if [[ -n $failed ]]; then warn "failed steps:$failed"; fi
    if ! $DRY_RUN && [[ $selected == "$STEPS" ]]; then
        info "Steps that need you:"
        info "- Join the tailnet (sudo tailscale up), then ./setup-linux.sh firewall if it failed"
        info "- Sign in: omo, Claude Code, gh auth login, tea login add, reoclo login"
        info "- 1Password: a service account token for op (OP_SERVICE_ACCOUNT_TOKEN in ~/.zshrc.local)"
        info "- omo's MCP servers and their keys in ~/.omo/agent/mcp.json, which this repo does not manage"
        info "- Open a new shell to load zsh"
    fi
    [[ -z $failed ]]
}

main "$@"
