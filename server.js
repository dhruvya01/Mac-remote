const express   = require('express');
const http      = require('http');
const { Server } = require('socket.io');
const robot     = require('robotjs');
const path      = require('path');
const fs        = require('fs');
const os        = require('os');
const { exec, execSync }  = require('child_process');
const QRCode    = require('qrcode');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

robot.setMouseDelay(0);

// ─── Helpers ──────────────────────────────────────────────────────────────────
function run(script) {
    return new Promise((res, rej) =>
        exec(`osascript -e '${script}'`, (e, out) => e ? rej(e) : res(out.trim()))
    );
}
function shell(cmd) {
    return new Promise((res, rej) =>
        exec(cmd, (e, out) => e ? rej(e) : res(out.trim()))
    );
}

// ─── QR Code ──────────────────────────────────────────────────────────────────
function getLocalIp() {
    for (const iface of Object.values(os.networkInterfaces()))
        for (const alias of iface)
            if (alias.family === 'IPv4' && !alias.internal) return alias.address;
    return '127.0.0.1';
}

app.get('/qr', async (req, res) => {
    const url = `http://${getLocalIp()}:${PORT}`;
    const dataUrl = await QRCode.toDataURL(url, { width: 300, margin: 1, color: { dark: '#6366f1', light: '#0f172a' } });
    res.json({ qr: dataUrl, url });
});

// ─── Now Playing ──────────────────────────────────────────────────────────────
app.get('/now-playing', async (req, res) => {
    const tryApp = async (appName) => {
        const script = `tell application "System Events"
            if (name of processes) contains "${appName}" then
                tell application "${appName}"
                    if player state is playing then
                        return (name of current track) & "|||" & (artist of current track) & "|||" & (album of current track) & "|||playing"
                    else if player state is paused then
                        return (name of current track) & "|||" & (artist of current track) & "|||" & (album of current track) & "|||paused"
                    else
                        return "stopped"
                    end if
                end tell
            else
                return "not_running"
            end if
        end tell`;
        try { return { result: await run(script), source: appName }; }
        catch { return { result: 'not_running', source: appName }; }
    };

    let { result, source } = await tryApp('Spotify');
    if (result === 'not_running' || result === 'stopped') ({ result, source } = await tryApp('Music'));
    if (result === 'not_running' || result === 'stopped') return res.json({ playing: false });

    const [title, artist, album, state] = result.split('|||');
    res.json({ playing: state === 'playing', title, artist, album, source });
});

// ─── Apps List ─────────────────────────────────────────────────────────────
app.get('/apps', async (req, res) => {
    try {
        // Fetch running apps
        const runningRaw = await run(`tell application "System Events" to get name of every process whose background only is false`);
        const runningApps = runningRaw.split(', ').map(a => a.trim()).filter(Boolean);
        
        // Fetch all installed apps (excluding junk/hidden)
        const allRaw = await shell(`find /Applications /System/Applications ~/Applications -maxdepth 2 -name "*.app" -type d 2>/dev/null`);
        let allApps = allRaw.split('\n')
            .map(p => p.split('/').pop().replace('.app', ''))
            .filter(n => n && !n.startsWith('.') && !n.includes('Uninstall'));
            
        // Combine, prioritize running apps but show all
        const appsSet = new Set([...runningApps, ...allApps]);
        const apps = Array.from(appsSet).sort((a, b) => {
            const aRun = runningApps.includes(a);
            const bRun = runningApps.includes(b);
            if (aRun && !bRun) return -1;
            if (!aRun && bRun) return 1;
            return a.localeCompare(b);
        });
        
        res.json({ apps });
    } catch { res.json({ apps: [] }); }
});

// ─── System Info (battery, volume, CPU) ──────────────────────────────────────
app.get('/system-info', async (req, res) => {
    const info = {};

    // Disk Space
    try {
        const disk = await shell(`df -h / | awk 'NR==2 {print $4}'`);
        info.diskFree = disk;
    } catch { info.diskFree = 'N/A'; }

    // Volume
    try {
        const vol = await run(`output volume of (get volume settings)`);
        info.volume = parseInt(vol);
    } catch { info.volume = 50; }

    // Muted
    try {
        const muted = await run(`output muted of (get volume settings)`);
        info.muted = muted === 'true';
    } catch { info.muted = false; }

    // CPU
    try {
        const cpu = await shell(`top -l 1 -s 0 | grep "CPU usage" | awk '{print $3}' | tr -d '%'`);
        info.cpu = parseFloat(cpu) || 0;
    } catch { info.cpu = 0; }

    // RAM
    try {
        const total = os.totalmem();
        const free = os.freemem();
        info.ramUsed = Math.round(((total - free) / total) * 100);
    } catch { info.ramUsed = 0; }

    // Uptime
    info.uptime = Math.floor(os.uptime() / 3600) + 'h ' + Math.floor((os.uptime() % 3600) / 60) + 'm';

    res.json(info);
});

// ─── Clipboard ────────────────────────────────────────────────────────────────
app.get('/clipboard', async (req, res) => {
    try {
        const text = await shell(`/usr/bin/pbpaste`);
        res.json({ text });
    } catch { res.json({ text: '' }); }
});

app.post('/clipboard', (req, res) => {
    try {
        const { text } = req.body;
        const child = require('child_process').spawn('/usr/bin/pbcopy');
        child.stdin.write(text || '');
        child.stdin.end();
        child.on('close', () => res.json({ ok: true }));
    } catch { res.json({ ok: false }); }
});

// ─── FFmpeg Live Screen Stream ──────────────────────────────────────────────
app.get('/live-stream', (req, res) => {
    res.writeHead(200, {
        'Content-Type': 'multipart/x-mixed-replace; boundary=ffmpeg',
        'Cache-Control': 'no-cache',
        'Connection': 'close',
        'Pragma': 'no-cache'
    });

    // Capture screen 0 at 30 fps, scale to 720p width (maintain aspect ratio) to save bandwidth
    const ffmpegPath = '/opt/homebrew/bin/ffmpeg';
    const ffmpeg = require('child_process').spawn(ffmpegPath, [
        '-f', 'avfoundation',
        '-i', '0:none',
        '-r', '30',
        '-f', 'mpjpeg',
        '-q:v', '10',
        '-vf', 'scale=1280:-1',
        'pipe:1'
    ]);

    ffmpeg.stderr.on('data', (data) => {
        console.log(`ffmpeg error: ${data}`);
    });

    ffmpeg.stdout.pipe(res);

    req.on('close', () => {
        ffmpeg.kill('SIGKILL');
    });
});

// ─── Socket.io ────────────────────────────────────────────────────────────────

io.on('connection', (socket) => {
    console.log('📱 Connected:', socket.id);

    socket.on('mousemove', ({ dx, dy }) => {
        const p = robot.getMousePos();
        robot.moveMouse(p.x + dx, p.y + dy);
    });

    socket.on('click', ({ button = 'left', double = false }) => {
        robot.mouseClick(button, double);
    });

    socket.on('scroll', ({ dx = 0, dy = 0 }) => {
        if (Math.abs(dy) > Math.abs(dx)) robot.scrollMouse(0, dy > 0 ? -1 : 1);
        else robot.scrollMouse(dx > 0 ? 1 : -1, 0);
    });

    socket.on('type', ({ key }) => {
        if (!key) return;
        try { robot.keyTap(key); }
        catch { try { robot.typeString(key); } catch {} }
    });

    socket.on('shortcut', ({ key, modifier }) => {
        if (process.platform === 'darwin' && modifier === 'control') {
            const kc = key === 'left' ? 123 : key === 'right' ? 124 : null;
            if (kc) { exec(`osascript -e 'tell application "System Events" to key code ${kc} using control down'`); return; }
        }
        try {
            if (modifier) {
                const mods = Array.isArray(modifier) ? modifier : [modifier];
                mods.forEach(m => robot.keyToggle(m, 'down'));
                robot.keyTap(key);
                mods.reverse().forEach(m => robot.keyToggle(m, 'up'));
            } else robot.keyTap(key);
        } catch (e) { console.error('Shortcut err', key, modifier); }
    });

    socket.on('cmd-shortcut', ({ key }) => {
        try {
            robot.keyToggle('command', 'down');
            robot.keyTap(key);
            robot.keyToggle('command', 'up');
        } catch {}
    });

    socket.on('system', ({ action }) => {
        const map = {
            lock:         `pmset displaysleepnow`,
            sleep:        `pmset sleepnow`,
            screenshot:   `osascript -e 'tell application "System Events" to keystroke "${'$'}" using {command down, shift down}'`,
            screenshot_area: `osascript -e 'tell application "System Events" to keystroke "4" using {command down, shift down}'`,
            mission:      `osascript -e 'tell application "System Events" to key code 160'`,
            launchpad:    `osascript -e 'tell application "System Events" to key code 131'`,
            spotlight:    `osascript -e 'tell application "System Events" to keystroke "space" using command down'`,
            notification: `osascript -e 'tell application "System Events" to keystroke "n" using {control down, command down}'`,
            brightness_up: `osascript -e 'tell application "System Events" to key code 144'`,
            brightness_down: `osascript -e 'tell application "System Events" to key code 145'`,
            screensaver:  `osascript -e 'tell application "System Events" to start current screen saver'`,
            empty_trash:  `osascript -e 'tell application "Finder" to empty trash'`,
            mute_mic:     `osascript -e 'if input volume of (get volume settings) is 0 then' -e 'set volume input volume 100' -e 'else' -e 'set volume input volume 0' -e 'end if'`,
            eject_drives: `osascript -e 'tell application "Finder" to eject (every disk whose ejectable is true)'`,
            display_sleep:`pmset displaysleepnow`,
            restart:      `osascript -e 'tell application "System Events" to restart'`,
            dark_mode:    `osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to not dark mode'`,
            hidden_files: `defaults read com.apple.finder AppleShowAllFiles | grep -q 'TRUE' && defaults write com.apple.finder AppleShowAllFiles FALSE || defaults write com.apple.finder AppleShowAllFiles TRUE; killall Finder`,
            clear_clipboard:`pbcopy < /dev/null`,
            open_settings:`open x-apple.systempreferences:`,
            open_downloads:`open ~/Downloads`,
            minimize_all: `osascript -e 'tell application "System Events" to keystroke "m" using {command down, option down}'`,
            show_desktop: `osascript -e 'tell application "System Events" to key code 103'`,
            force_quit:   `osascript -e 'tell application "System Events" to key code 53 using {command down, option down}'`,
            delete_selected:`osascript -e 'tell application "System Events" to key code 51 using command down'`,
            ping_mac:     `afplay /System/Library/Sounds/Ping.aiff`,
            zoom_in:      `osascript -e 'tell application "System Events" to key code 24 using {command down, option down}'`,
            zoom_out:     `osascript -e 'tell application "System Events" to key code 27 using {command down, option down}'`,
            invert_colors:`osascript -e 'tell application "System Events" to key code 28 using {command down, option down, control down}'`,
            read_clipboard:`if [ -z "$(pbpaste)" ]; then say "Clipboard is empty"; else pbpaste | say; fi`,
            close_window: `osascript -e 'tell application "System Events" to keystroke "w" using command down'`,
            quit_active_app: `osascript -e 'tell application "System Events" to keystroke "q" using command down'`,
            toggle_fullscreen: `osascript -e 'tell application "System Events" to keystroke "f" using {command down, control down}'`,
            new_finder:   `osascript -e 'tell application "Finder" to make new Finder window to (path to home folder)' -e 'tell application "Finder" to activate'`,
            web_search:   `open "https://google.com"`,
            paste_mac:    `osascript -e 'tell application "System Events" to keystroke "v" using command down'`,
            open_calculator:`open -a Calculator`,
            activity_monitor:`open -a "Activity Monitor"`,
            toggle_mute:  `osascript -e 'set volume output muted not (output muted of (get volume settings))'`,
            speak_time:   `osascript -e 'say "The time is " & time string of (current date)'`,
            key_cut:      `osascript -e 'tell application "System Events" to keystroke "x" using command down'`,
            key_copy:     `osascript -e 'tell application "System Events" to keystroke "c" using command down'`,
            key_paste:    `osascript -e 'tell application "System Events" to keystroke "v" using command down'`,
            key_undo:     `osascript -e 'tell application "System Events" to keystroke "z" using command down'`,
            key_redo:     `osascript -e 'tell application "System Events" to keystroke "z" using {command down, shift down}'`,
            key_select_all:`osascript -e 'tell application "System Events" to keystroke "a" using command down'`,
            key_del_fwd:  `osascript -e 'tell application "System Events" to key code 117'`,
            key_find:     `osascript -e 'tell application "System Events" to keystroke "f" using command down'`,
            key_save:     `osascript -e 'tell application "System Events" to keystroke "s" using command down'`,
            key_print:    `osascript -e 'tell application "System Events" to keystroke "p" using command down'`,
            key_new_tab:  `osascript -e 'tell application "System Events" to keystroke "t" using command down'`,
            key_refresh:  `osascript -e 'tell application "System Events" to keystroke "r" using command down'`,
            key_pg_up:    `osascript -e 'tell application "System Events" to key code 116'`,
            key_pg_dn:    `osascript -e 'tell application "System Events" to key code 121'`,
            key_home:     `osascript -e 'tell application "System Events" to key code 115'`,
            key_end:      `osascript -e 'tell application "System Events" to key code 119'`,
            key_zoom_in:  `osascript -e 'tell application "System Events" to keystroke "+" using command down'`,
            key_zoom_out: `osascript -e 'tell application "System Events" to keystroke "-" using command down'`,
            key_zoom_reset:`osascript -e 'tell application "System Events" to keystroke "0" using command down'`,
            key_hide_app: `osascript -e 'tell application "System Events" to keystroke "h" using command down'`,
            key_hide_others:`osascript -e 'tell application "System Events" to keystroke "h" using {command down, option down}'`,
            key_next_win: `osascript -e 'tell application "System Events" to keystroke "\`" using command down'`,
            toggle_dock:  `osascript -e 'tell application "System Events" to set autohide of dock preferences to not (autohide of dock preferences)'`,
            toggle_menu_bar:`osascript -e 'tell application "System Events" to set autohide menu bar of dock preferences to not (autohide menu bar of dock preferences)'`,
            vol_max:      `osascript -e 'set volume output volume 100'`,
            vol_min:      `osascript -e 'set volume output volume 15'`,
            log_out:      `osascript -e 'tell application "System Events" to log out'`,
            open_siri:    `open -a Siri`,
            start_dictation:`osascript -e 'tell application "System Events" to key code 63' -e 'tell application "System Events" to key code 63'`,
            say_joke:     `say "Why do programmers prefer dark mode? Because light attracts bugs!"`,
            num_1:        `osascript -e 'tell application "System Events" to keystroke "1"'`,
            num_2:        `osascript -e 'tell application "System Events" to keystroke "2"'`,
            num_3:        `osascript -e 'tell application "System Events" to keystroke "3"'`,
            num_4:        `osascript -e 'tell application "System Events" to keystroke "4"'`,
            num_5:        `osascript -e 'tell application "System Events" to keystroke "5"'`,
            num_6:        `osascript -e 'tell application "System Events" to keystroke "6"'`,
            num_7:        `osascript -e 'tell application "System Events" to keystroke "7"'`,
            num_8:        `osascript -e 'tell application "System Events" to keystroke "8"'`,
            num_9:        `osascript -e 'tell application "System Events" to keystroke "9"'`,
            num_0:        `osascript -e 'tell application "System Events" to keystroke "0"'`,
            num_dot:      `osascript -e 'tell application "System Events" to keystroke "."'`,
            num_eq:       `osascript -e 'tell application "System Events" to keystroke "="'`,
            num_add:      `osascript -e 'tell application "System Events" to keystroke "+"'`,
            num_sub:      `osascript -e 'tell application "System Events" to keystroke "-"'`,
            num_mul:      `osascript -e 'tell application "System Events" to keystroke "*"'`,
            num_div:      `osascript -e 'tell application "System Events" to keystroke "/"'`,
            num_enter:    `osascript -e 'tell application "System Events" to key code 36'`,
            num_esc:      `osascript -e 'tell application "System Events" to key code 53'`,
            num_tab:      `osascript -e 'tell application "System Events" to key code 48'`,
            num_space:    `osascript -e 'tell application "System Events" to key code 49'`,
            num_del:      `osascript -e 'tell application "System Events" to key code 51'`,
            num_caps:     `osascript -e 'tell application "System Events" to key code 57'`,
            num_screenshot:`osascript -e 'tell application "System Events" to keystroke "4" using {command down, control down, shift down}'`,
            fmt_bold:     `osascript -e 'tell application "System Events" to keystroke "b" using command down'`,
            fmt_italic:   `osascript -e 'tell application "System Events" to keystroke "i" using command down'`,
            fmt_underline:`osascript -e 'tell application "System Events" to keystroke "u" using command down'`,
            fmt_align_left:`osascript -e 'tell application "System Events" to keystroke "{" using command down'`,
            fmt_align_center:`osascript -e 'tell application "System Events" to keystroke "|" using command down'`,
            fmt_align_right:`osascript -e 'tell application "System Events" to keystroke "}" using command down'`,
            fnd_new_folder:`osascript -e 'tell application "System Events" to keystroke "n" using {command down, shift down}'`,
            fnd_get_info: `osascript -e 'tell application "System Events" to keystroke "i" using command down'`,
            fnd_duplicate:`osascript -e 'tell application "System Events" to keystroke "d" using command down'`,
            fnd_del_imm:  `osascript -e 'tell application "System Events" to key code 51 using {command down, option down}'`,
            fnd_connect_server:`osascript -e 'tell application "System Events" to keystroke "k" using command down'`,
            web_yt:       `open "https://youtube.com"`,
            web_nf:       `open "https://netflix.com"`,
            web_rd:       `open "https://reddit.com"`,
            web_tw:       `open "https://x.com"`,
            web_gm:       `open "https://mail.google.com"`,
            web_cg:       `open "https://chatgpt.com"`,
            web_gh:       `open "https://github.com"`,
            web_amz:      `open "https://amazon.com"`,
            adm_dock:     `killall Dock`,
            adm_finder:   `killall Finder`,
            adm_menu:     `killall SystemUIServer`,
            adm_ip:       `say "Your IP is $(curl -s ifconfig.me)"`,
            adm_cpu:      `uptime | awk -F'load averages:' '{ print $2 }' | say`,
            adm_lock:     `osascript -e 'tell application "System Events" to keystroke "q" using {control down, command down}'`,
            adm_net:      `open x-apple.systempreferences:com.apple.preference.network`,
            adm_bt:       `open x-apple.systempreferences:com.apple.preference.bluetooth`,
            adm_disp:     `open x-apple.systempreferences:com.apple.preference.displays`
        };
        if (map[action]) {
            exec(map[action], (err) => {
                if (err) socket.emit('toast-error', { msg: `Failed: ${action}` });
            });
        }
    });

    socket.on('set-volume', ({ level }) => {
        const v = Math.max(0, Math.min(100, Math.round(level)));
        run(`set volume output volume ${v}`).catch(() => {});
    });

    socket.on('launch-app', ({ name }) => {
        exec(`osascript -e 'tell application "${name}" to activate'`, (err) => {
            if (err) socket.emit('toast-error', { msg: `Failed to open ${name}` });
        });
    });

    socket.on('quit-app', ({ name }) => {
        exec(`osascript -e 'tell application "${name}" to quit'`, (err) => {
            if (err) socket.emit('toast-error', { msg: `Failed to quit ${name}` });
        });
    });

    socket.on('media', async ({ action }) => {
        const spotify = { play: 'playpause', next: 'next track', prev: 'previous track' };
        const music   = { play: 'playpause', next: 'next track', prev: 'previous track' };
        
        try {
            const runningRaw = await run(`tell application "System Events" to get name of every process whose background only is false`);
            const running = runningRaw.split(', ').map(a => a.trim());
            
            if (running.includes('Spotify')) {
                exec(`osascript -e 'tell application "Spotify" to ${spotify[action]}'`, err => {
                    if (err) socket.emit('toast-error', { msg: `Spotify error` });
                });
            } else if (running.includes('Music')) {
                exec(`osascript -e 'tell application "Music" to ${music[action]}'`, err => {
                    if (err) socket.emit('toast-error', { msg: `Music error` });
                });
            } else {
                socket.emit('toast-error', { msg: `No music app running!` });
            }
        } catch {
            socket.emit('toast-error', { msg: `Media control failed` });
        }
    });

    socket.on('macro', ({ name, custom }) => {
        if (name === 'custom' && custom) {
            exec(custom, (err, out) => socket.emit('macro-result', { out, err: err?.message }));
            return;
        }
        const macros = {
            morning: () => {
                exec(`osascript -e 'tell application "Safari" to activate'`);
                setTimeout(() => exec(`osascript -e 'tell application "Mail" to activate'`), 1500);
                setTimeout(() => exec(`osascript -e 'tell application "Spotify" to activate'`), 3000);
                setTimeout(() => exec(`osascript -e 'tell application "Spotify" to play'`), 3800);
            },
            focus: () => {
                exec(`osascript -e 'tell application "System Events" to keystroke "m" using {option down, command down}'`);
            },
            present: () => exec(`osascript -e 'tell application "Keynote" to activate'`),
            dnd: () => exec(`osascript -e 'tell application "System Events" to keystroke "n" using {control down, command down}'`),
            caffeine: () => exec(`caffeinate -u -t 3600 &`),
            open_browser: () => exec(`osascript -e 'tell application "Safari" to activate'`),
            terminal: () => exec(`osascript -e 'tell application "Terminal" to activate'`),
            quick_note: () => exec(`osascript -e 'tell application "Notes" to activate' -e 'delay 0.5' -e 'tell application "System Events" to keystroke "n" using command down'`),
            new_email: () => exec(`osascript -e 'tell application "Mail" to activate' -e 'delay 0.5' -e 'tell application "System Events" to keystroke "n" using command down'`),
            new_event: () => exec(`osascript -e 'tell application "Calendar" to activate' -e 'delay 0.5' -e 'tell application "System Events" to keystroke "n" using command down'`),
            screen_record: () => exec(`osascript -e 'tell application "System Events" to keystroke "5" using {command down, shift down}'`),
            focus_timer: () => spawn('sh', ['-c', 'sleep 1500 && afplay /System/Library/Sounds/Glass.aiff && osascript -e \'display notification "Focus session complete! Time for a break." with title "Pomodoro Timer"\''], { detached: true, stdio: 'ignore' }).unref()
        };
        if (macros[name]) {
            try { macros[name](); } catch { socket.emit('toast-error', { msg: `Macro failed` }); }
        }
    });

    socket.on('speak', ({ text }) => {
        if (text) spawn('say', [text]);
    });

    socket.on('disconnect', () => console.log('📴 Disconnected:', socket.id));
});

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    const ip = getLocalIp();
    console.log(`\n╔═══════════════════════════════════════╗`);
    console.log(`║  🍎 Mac Remote Pro — Running!         ║`);
    console.log(`║  http://${ip}:${PORT}                 ║`);
    console.log(`╚═══════════════════════════════════════╝\n`);
});
