#!/bin/bash
set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# GitHub repository
REPO_OWNER="thomas-lebeau"
REPO_NAME="resideo"
DIR_NAME="raspberry-home-monitor"
BINARY_NAME="raspberry-home-monitor"
SERVICE_NAME="${BINARY_NAME}.service"
UPDATE_SERVICE_NAME="${BINARY_NAME}-update.service"
UPDATE_TIMER_NAME="${BINARY_NAME}-update.timer"

# Parse arguments
AUTO_YES=false
while [ $# -gt 0 ]; do
    case "$1" in
        -y|--yes)
            AUTO_YES=true
            ;;
        *)
            echo -e "${RED}Error: Unknown option: $1${NC}" >&2
            exit 1
            ;;
    esac
    shift
done

echo ""
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${BLUE}  Raspberry Home Monitor Installation${NC}"
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""

# Check if running as root
IS_ROOT=false
if [ "$EUID" -eq 0 ]; then
    IS_ROOT=true
    CURRENT_USER="${SUDO_USER:-root}"
else
    CURRENT_USER="$USER"
fi

# Detect architecture
echo -e "${BLUE}Detecting system architecture...${NC}"
ARCH=$(uname -m)
case "$ARCH" in
    x86_64)
        ARCHIVE_NAME="${BINARY_NAME}-linux-x64.tar.gz"
        echo -e "${GREEN}✓ Detected: x86_64 (x64)${NC}"
        ;;
    armv7l|armv6l)
        ARCHIVE_NAME="${BINARY_NAME}-linux-armv7.tar.gz"
        echo -e "${GREEN}✓ Detected: ARM (ARMv7)${NC}"
        ;;
    aarch64|arm64)
        ARCHIVE_NAME="${BINARY_NAME}-linux-arm64.tar.gz"
        echo -e "${GREEN}✓ Detected: ARM64${NC}"
        ;;
    *)
        echo -e "${RED}Error: Unsupported architecture: $ARCH${NC}"
        echo "Supported architectures: x86_64, armv7l, armv6l, aarch64"
        exit 1
        ;;
esac

# Determine installation directory
if [ "$IS_ROOT" = true ] || [ -w "/usr/local" ]; then
    INSTALL_DIR="/usr/local"
elif [ -w "$HOME/.local/" ]; then
    INSTALL_DIR="$HOME/.local"
else
    echo -e "${RED}Error: Cannot write to /usr/local or ~/.local${NC}"
    echo "Please run with sudo or create ~/.local directory"
    exit 1
fi

mkdir -p "$INSTALL_DIR"
TARGET_DIR="$INSTALL_DIR/$DIR_NAME"
TEMP_FILE=""
STAGE_DIR=""
BACKUP_CANDIDATE=""
BACKUP_DIR=""
LOCK_DIR=""
TEMP_LINK=""
CREATED_UPDATE_SERVICE_FILE=""
CREATED_UPDATE_TIMER_FILE=""
INSTALL_SUCCEEDED=false
SERVICE_WAS_ACTIVE=false

cleanup() {
    trap '' TERM INT
    if [ "$INSTALL_SUCCEEDED" != true ]; then
        if [ -n "$CREATED_UPDATE_TIMER_FILE" ]; then
            rm -f "$CREATED_UPDATE_TIMER_FILE"
        fi
        if [ -n "$CREATED_UPDATE_SERVICE_FILE" ]; then
            rm -f "$CREATED_UPDATE_SERVICE_FILE"
        fi
    fi
    if [ -n "$BACKUP_CANDIDATE" ] && [ -d "$BACKUP_CANDIDATE" ]; then
        rmdir "$BACKUP_CANDIDATE" 2>/dev/null || true
    fi
    if [ -n "$BACKUP_DIR" ] && [ -d "$BACKUP_DIR" ]; then
        if [ "$INSTALL_SUCCEEDED" = true ]; then
            rm -rf "$BACKUP_DIR"
        else
            echo -e "${YELLOW}Restoring previous installation from backup...${NC}" >&2
            FAILED_DIR=""
            if [ -e "$TARGET_DIR" ]; then
                FAILED_DIR=$(mktemp -d "$INSTALL_DIR/.${DIR_NAME}.failed.XXXXXX" 2>/dev/null || true)
                if [ -n "$FAILED_DIR" ]; then
                    rmdir "$FAILED_DIR" 2>/dev/null || true
                    mv "$TARGET_DIR" "$FAILED_DIR" 2>/dev/null || rm -rf "$TARGET_DIR"
                else
                    rm -rf "$TARGET_DIR"
                fi
            fi
            if mv "$BACKUP_DIR" "$TARGET_DIR" 2>/dev/null; then
                if [ -n "$FAILED_DIR" ] && [ -e "$FAILED_DIR" ]; then
                    rm -rf "$FAILED_DIR"
                fi
                if [ "$SERVICE_WAS_ACTIVE" = true ]; then
                    systemctl restart "$SERVICE_NAME" 2>/dev/null || true
                fi
            fi
        fi
    fi
    if [ -n "$TEMP_FILE" ]; then
        rm -f "$TEMP_FILE"
    fi
    if [ -n "$STAGE_DIR" ]; then
        rm -rf "$STAGE_DIR"
    fi
    if [ -n "$TEMP_LINK" ]; then
        rm -f "$TEMP_LINK"
    fi
    if [ -n "$LOCK_DIR" ]; then
        rmdir "$LOCK_DIR" 2>/dev/null || true
    fi
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

verify_service_started() {
    local initial_pid=""
    local state=""
    local sub_state=""
    local restarts=""
    local main_pid=""

    for _ in 1 2 3 4 5; do
        sleep 1
        state=$(systemctl show -p ActiveState --value "$SERVICE_NAME" 2>/dev/null || true)
        sub_state=$(systemctl show -p SubState --value "$SERVICE_NAME" 2>/dev/null || true)
        restarts=$(systemctl show -p NRestarts --value "$SERVICE_NAME" 2>/dev/null || true)
        main_pid=$(systemctl show -p MainPID --value "$SERVICE_NAME" 2>/dev/null || true)

        if [ "$state" != "active" ] || [ "$sub_state" != "running" ]; then
            return 1
        fi
        if [ -n "$restarts" ] && [ "$restarts" != "0" ]; then
            return 1
        fi
        if [ -z "$main_pid" ] || [ "$main_pid" = "0" ]; then
            return 1
        fi
        if [ -z "$initial_pid" ]; then
            initial_pid="$main_pid"
        elif [ "$main_pid" != "$initial_pid" ]; then
            return 1
        fi
    done

    return 0
}

# Acquire a shared lock before selecting/downloading a release so a slower
# installer cannot overtake and downgrade a newer concurrent installation.
LOCK_FILE="$INSTALL_DIR/.${BINARY_NAME}.lock"
LOCK_WAIT_TIMEOUT=240
if command -v flock >/dev/null 2>&1; then
    exec 9>"$LOCK_FILE"
    if ! flock -n 9; then
        echo -e "${YELLOW}Another installation or update is already in progress, waiting for lock...${NC}"
        if ! flock -w "$LOCK_WAIT_TIMEOUT" 9; then
            echo -e "${RED}Error: Timed out waiting for installation lock ($LOCK_FILE)${NC}" >&2
            exit 1
        fi
    fi
else
    FALLBACK_LOCK_DIR="${LOCK_FILE}.d"
    WAIT_SECONDS=0
    while ! mkdir "$FALLBACK_LOCK_DIR" 2>/dev/null; do
        if [ "$WAIT_SECONDS" -eq 0 ]; then
            echo -e "${YELLOW}Another installation or update is already in progress, waiting for lock...${NC}"
        fi
        if [ "$WAIT_SECONDS" -ge "$LOCK_WAIT_TIMEOUT" ]; then
            echo -e "${RED}Error: Timed out waiting for installation lock ($FALLBACK_LOCK_DIR)${NC}" >&2
            exit 1
        fi
        sleep 1
        WAIT_SECONDS=$((WAIT_SECONDS + 1))
    done
    LOCK_DIR="$FALLBACK_LOCK_DIR"
fi

DOWNLOAD_URL="https://github.com/$REPO_OWNER/$REPO_NAME/releases/latest/download/$ARCHIVE_NAME"

# Releases published before the arm64 build existed only ship armv7
if [[ "$ARCHIVE_NAME" == *-linux-arm64.tar.gz ]]; then
    HTTP_CODE=$(curl -sIL --retry 3 --connect-timeout 10 --max-time 30 -o /dev/null -w '%{http_code}' "$DOWNLOAD_URL" || true)
    if [ "$HTTP_CODE" = "404" ]; then
        ARCHIVE_NAME="${BINARY_NAME}-linux-armv7.tar.gz"
        DOWNLOAD_URL="https://github.com/$REPO_OWNER/$REPO_NAME/releases/latest/download/$ARCHIVE_NAME"
        echo -e "${YELLOW}⚠ No ARM64 build in the latest release, falling back to ARMv7${NC}"
    elif [[ "$HTTP_CODE" != 2* ]]; then
        echo -e "${RED}Error: Could not check for ARM64 build (HTTP $HTTP_CODE)${NC}"
        exit 1
    fi
fi

echo ""
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${BLUE}  Step 1: Installing Binary${NC}"
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""

# Download and stage completely before touching the live installation
TEMP_FILE=$(mktemp)
echo -e "${YELLOW}Downloading $ARCHIVE_NAME...${NC}"
if curl -fL --connect-timeout 15 --max-time 180 -o "$TEMP_FILE" "$DOWNLOAD_URL"; then
    echo -e "${GREEN}✓ Download complete${NC}"
else
    echo -e "${RED}Error: Failed to download archive${NC}"
    exit 1
fi

# Extract into a staging directory on the same filesystem so the swap is atomic
STAGE_DIR=$(mktemp -d "$INSTALL_DIR/.${DIR_NAME}.XXXXXX")
echo -e "${YELLOW}Extracting archive...${NC}"
if tar -xzf "$TEMP_FILE" --no-same-owner -C "$STAGE_DIR"; then
    echo -e "${GREEN}✓ Extraction complete${NC}"
else
    echo -e "${RED}Error: Failed to extract archive${NC}"
    exit 1
fi

if [ ! -f "$STAGE_DIR/$BINARY_NAME" ]; then
    echo -e "${RED}Error: Binary $BINARY_NAME not found in archive${NC}"
    exit 1
fi

chmod 755 "$STAGE_DIR"
chmod +x "$STAGE_DIR/$BINARY_NAME"

if ! "$STAGE_DIR/$BINARY_NAME" --version >/dev/null 2>&1; then
    echo -e "${RED}Error: Staged binary failed --version health check${NC}"
    exit 1
fi

rm -f "$TEMP_FILE"
TEMP_FILE=""

if [ "$IS_ROOT" = true ] && [ -f "/etc/systemd/system/$SERVICE_NAME" ] && systemctl is-active --quiet "$SERVICE_NAME"; then
    SERVICE_WAS_ACTIVE=true
fi

# Atomically replace the live installation; defer signals across the two renames
# and only assign BACKUP_DIR once it holds the previous installation.
echo -e "${YELLOW}Installing to $TARGET_DIR...${NC}"
trap '' TERM INT
if [ -d "$TARGET_DIR" ]; then
    BACKUP_CANDIDATE=$(mktemp -d "$INSTALL_DIR/.${DIR_NAME}.backup.XXXXXX")
    rmdir "$BACKUP_CANDIDATE"
    mv "$TARGET_DIR" "$BACKUP_CANDIDATE"
    BACKUP_DIR="$BACKUP_CANDIDATE"
    BACKUP_CANDIDATE=""
fi
mv "$STAGE_DIR" "$TARGET_DIR"
STAGE_DIR=""
trap 'exit 143' TERM
trap 'exit 130' INT

# Atomically update symlink to binary
mkdir -p "$INSTALL_DIR/bin"
TEMP_LINK="$INSTALL_DIR/bin/.${BINARY_NAME}.tmp.$$"
ln -sfn "$TARGET_DIR/$BINARY_NAME" "$TEMP_LINK"
mv -f "$TEMP_LINK" "$INSTALL_DIR/bin/$BINARY_NAME"
TEMP_LINK=""

echo -e "${GREEN}✓ Binary installed successfully${NC}"
BINARY_PATH="$INSTALL_DIR/bin/$BINARY_NAME"

# Check if install directory is in PATH
if echo "$PATH" | grep -q "$INSTALL_DIR/bin"; then
    echo -e "${GREEN}✓ $INSTALL_DIR/bin is in your PATH${NC}"
else
    echo -e "${YELLOW}⚠ $INSTALL_DIR/bin is not in your PATH${NC}"
    echo "  Add this line to your shell profile (~/.bashrc, ~/.zshrc, etc.):"
    echo "  export PATH=\"$INSTALL_DIR/bin:\$PATH\""
fi

# Service installation (only if running as root)
if [ "$IS_ROOT" = true ]; then
    echo ""
    echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "${BLUE}  Step 2: Setting Up Systemd Service${NC}"
    echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo ""

    SERVICE_FILE="/etc/systemd/system/$SERVICE_NAME"

    if [ -f "$SERVICE_FILE" ]; then
        # Service file already exists (update scenario)
        echo -e "${YELLOW}Service file already exists at $SERVICE_FILE${NC}"
        echo -e "${GREEN}✓ Binary updated${NC}"
        echo ""

        if [ "$AUTO_YES" = true ]; then
            if [ "$SERVICE_WAS_ACTIVE" = true ]; then
                echo -e "${YELLOW}Restarting service...${NC}"
                if systemctl restart "$SERVICE_NAME" && verify_service_started; then
                    echo -e "${GREEN}✓ Service restarted and running${NC}"
                else
                    echo -e "${RED}Error: Service failed to start cleanly after update${NC}"
                    exit 1
                fi
            else
                echo -e "${YELLOW}Service is not running, skipping restart${NC}"
            fi
        else
            # Ask if user wants to restart the service
            if [ -t 0 ]; then
                read -p "$(echo -e "${BLUE}Would you like to restart the service now to apply the update? [Y/n]${NC} ")" -n 1 -r
            elif (exec < /dev/tty) 2>/dev/null; then
                read -p "$(echo -e "${BLUE}Would you like to restart the service now to apply the update? [Y/n]${NC} ")" -n 1 -r < /dev/tty
            else
                REPLY=""
            fi
            echo
            if [[ $REPLY =~ ^[Yy]$ ]] || [[ -z $REPLY ]]; then
                echo -e "${YELLOW}Restarting service...${NC}"
                if systemctl restart "$SERVICE_NAME"; then
                    echo -e "${GREEN}✓ Service restarted successfully${NC}"
                else
                    echo -e "${RED}Error: Failed to restart service${NC}"
                    echo -e "${BLUE}You can restart it manually with:${NC}"
                    echo -e "  ${GREEN}sudo systemctl restart $SERVICE_NAME${NC}"
                fi
            else
                echo -e "${BLUE}Skipped restart. To apply the update later, run:${NC}"
                echo -e "  ${GREEN}sudo systemctl restart $SERVICE_NAME${NC}"
            fi
        fi
    else
        # First time installation
        echo -e "${YELLOW}Installing service file...${NC}"

        # Copy service file from installation directory
        if [ -f "$INSTALL_DIR/$DIR_NAME/$SERVICE_NAME" ]; then
            cp "$INSTALL_DIR/$DIR_NAME/$SERVICE_NAME" "$SERVICE_FILE"
            echo -e "${GREEN}✓ Service file installed${NC}"
        else
            echo -e "${RED}Error: Service template not found in release${NC}"
            exit 1
        fi

        echo ""
        echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
        echo -e "${YELLOW}  ⚠ Configuration Required${NC}"
        echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
        echo ""
        echo "Please edit the service file to configure:"
        echo "  1. User to run the service as"
        echo "  2. Path to your .env file"
        echo "  3. Plugin store path (ReadWritePaths), in that user's home directory"
        echo ""
        echo -e "  ${GREEN}sudo nano $SERVICE_FILE${NC}"
        echo ""
        echo "Then enable and start the service:"
        echo -e "  ${GREEN}sudo systemctl daemon-reload${NC}"
        echo -e "  ${GREEN}sudo systemctl enable $SERVICE_NAME${NC}"
        echo -e "  ${GREEN}sudo systemctl start $SERVICE_NAME${NC}"
    fi

    UPDATE_SERVICE_FILE="/etc/systemd/system/$UPDATE_SERVICE_NAME"
    UPDATE_TIMER_FILE="/etc/systemd/system/$UPDATE_TIMER_NAME"
    UPDATE_SERVICE_SRC="$INSTALL_DIR/$DIR_NAME/$UPDATE_SERVICE_NAME"
    UPDATE_TIMER_SRC="$INSTALL_DIR/$DIR_NAME/$UPDATE_TIMER_NAME"

    if [ -f "$UPDATE_SERVICE_SRC" ] && [ -f "$UPDATE_TIMER_SRC" ]; then
        echo ""
        echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
        echo -e "${BLUE}  Step 3: Setting Up Auto-Update Timer${NC}"
        echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
        echo ""

        TIMER_NEWLY_INSTALLED=false
        UNITS_UPDATED=false

        if [ ! -f "$UPDATE_SERVICE_FILE" ]; then
            cp "$UPDATE_SERVICE_SRC" "$UPDATE_SERVICE_FILE"
            CREATED_UPDATE_SERVICE_FILE="$UPDATE_SERVICE_FILE"
            UNITS_UPDATED=true
            echo -e "${GREEN}✓ Auto-update service installed${NC}"
        elif ! cmp -s "$UPDATE_SERVICE_SRC" "$UPDATE_SERVICE_FILE"; then
            cp "$UPDATE_SERVICE_SRC" "$UPDATE_SERVICE_FILE"
            UNITS_UPDATED=true
            echo -e "${GREEN}✓ Auto-update service installed${NC}"
        else
            echo -e "${GREEN}✓ Auto-update service already up to date${NC}"
        fi

        if [ ! -f "$UPDATE_TIMER_FILE" ]; then
            cp "$UPDATE_TIMER_SRC" "$UPDATE_TIMER_FILE"
            CREATED_UPDATE_TIMER_FILE="$UPDATE_TIMER_FILE"
            TIMER_NEWLY_INSTALLED=true
            UNITS_UPDATED=true
            echo -e "${GREEN}✓ Auto-update timer installed${NC}"
        else
            echo -e "${YELLOW}Auto-update timer already exists at $UPDATE_TIMER_FILE (preserving existing schedule)${NC}"
        fi

        if [ "$UNITS_UPDATED" = true ]; then
            systemctl daemon-reload
        fi

        if [ "$TIMER_NEWLY_INSTALLED" = true ]; then
            if systemctl enable --now "$UPDATE_TIMER_NAME"; then
                echo -e "${GREEN}✓ Auto-update timer enabled (checks daily)${NC}"
            else
                echo -e "${YELLOW}⚠ Could not start auto-update timer automatically. Enable it with:${NC}"
                echo -e "  ${GREEN}sudo systemctl enable --now $UPDATE_TIMER_NAME${NC}"
            fi
        fi
    fi

    echo ""
    echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "${GREEN}  ✓ Installation Complete!${NC}"
    echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo ""

    echo -e "${BLUE}Useful Commands:${NC}"
    echo "  View logs:       sudo journalctl -u $SERVICE_NAME -f"
    echo "  Stop service:    sudo systemctl stop $SERVICE_NAME"
    echo "  Start service:   sudo systemctl start $SERVICE_NAME"
    echo "  Restart:         sudo systemctl restart $SERVICE_NAME"
    echo "  Status:          sudo systemctl status $SERVICE_NAME"
    echo "  Update status:   sudo systemctl status $UPDATE_TIMER_NAME"
    echo "  Update logs:     sudo journalctl -u $UPDATE_SERVICE_NAME"
    echo "  Disable updates: sudo systemctl disable --now $UPDATE_TIMER_NAME"

else
    # Not running as root
    echo ""
    echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "${GREEN}  ✓ Binary Installation Complete!${NC}"
    echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo ""

    echo -e "${BLUE}Installed:${NC} $ARCHIVE_NAME"
    echo -e "${BLUE}Location:${NC}  $BINARY_PATH"
    echo ""

    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "${YELLOW}  ⚠ Systemd Service Not Installed${NC}"
    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo ""
    echo "To install as a systemd service (required for auto-start on boot),"
    echo "please run this script again with sudo:"
    echo ""
    echo -e "  ${GREEN}curl -fsSL https://raw.githubusercontent.com/$REPO_OWNER/$REPO_NAME/main/scripts/install.sh | sudo bash${NC}"
    echo ""
    echo "Or test the binary manually:"
    echo -e "  ${GREEN}$BINARY_NAME --help${NC}"
fi

INSTALL_SUCCEEDED=true

echo ""
