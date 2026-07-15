/* ─── Socket ───────────────────────────────────────────────────────────────── */
const socket = io();

/* ─── Helpers ──────────────────────────────────────────────────────────────── */
const $ = id => document.getElementById(id);

function haptic(type = 'light') {
    if (!navigator.vibrate) return;
    const map = { light: 8, medium: 20, heavy: 50 };
    navigator.vibrate(map[type] || 8);
}

let toastTimer;
function toast(msg, duration = 2000, isError = false) {
    const el = $('toast');
    el.textContent = msg;
    if (isError) el.classList.add('error');
    else el.classList.remove('error');
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show', 'error'), duration);
}

// Global server errors
socket.on('toast-error', ({ msg }) => {
    toast(`❌ ${msg}`, 3000, true);
    haptic('heavy');
});

/* ─── Connection Status ─────────────────────────────────────────────────────── */
socket.on('connect', () => {
    $('status-dot').classList.add('on');
    $('status-text').textContent = 'Connected ✓';
    toast('🍎 Connected to Mac!');
});
socket.on('disconnect', () => {
    $('status-dot').classList.remove('on');
    $('status-text').textContent = 'Disconnected';
});

/* ─── Theme System ─────────────────────────────────────────────────────────── */
const themes = ['aurora','rose','ocean','forest','midnight','candy','sunset','neon'];
const root   = document.documentElement;

function applyTheme(theme) {
    root.setAttribute('data-theme', theme);
    localStorage.setItem('mac-remote-theme', theme);
    document.querySelectorAll('.theme-card').forEach(c =>
        c.classList.toggle('active', c.dataset.theme === theme));
}

$('btn-theme-toggle').addEventListener('click', () => {
    $('theme-drawer').classList.toggle('open');
    $('drawer-backdrop').classList.toggle('active');
    haptic('light');
});
$('drawer-backdrop').addEventListener('click', () => {
    $('theme-drawer').classList.remove('open');
    $('drawer-backdrop').classList.remove('active');
});
document.querySelectorAll('.theme-card').forEach(c => {
    c.addEventListener('click', () => { applyTheme(c.dataset.theme); haptic('medium'); });
});
applyTheme(localStorage.getItem('mac-remote-theme') || 'aurora');

/* ─── QR Code ──────────────────────────────────────────────────────────────── */
$('btn-qr').addEventListener('click', async () => {
    $('qr-modal').classList.add('open');
    haptic('light');
    try {
        const res = await fetch('/qr');
        const data = await res.json();
        $('qr-img').src = data.qr;
        $('qr-url').textContent = data.url;
    } catch { $('qr-url').textContent = 'Could not load QR'; }
});
$('btn-close-qr').addEventListener('click', () => $('qr-modal').classList.remove('open'));
$('qr-modal').addEventListener('click', e => { if (e.target === $('qr-modal')) $('qr-modal').classList.remove('open'); });

/* ─── Tab Navigation ────────────────────────────────────────────────────────── */
let currentIdx = 0;
const pages    = document.querySelectorAll('.page');
const tabItems = document.querySelectorAll('.tab-item');

function switchTab(idx, source = 'click') {
    if (idx === currentIdx) return;
    const prev = currentIdx;
    currentIdx = idx;

    pages[prev].classList.remove('active');
    tabItems[prev].classList.remove('active');
    pages[idx].classList.add('active');
    tabItems[idx].classList.add('active');

    if (source !== 'swipe') haptic('light');

    // Lazy-load tabs
    if (idx === 1) loadNowPlaying();
    if (idx === 2) loadApps();
    if (idx === 3) loadSystemInfo();
}

tabItems.forEach((btn, i) => btn.addEventListener('click', () => switchTab(i)));

// Activate first
pages[0].classList.add('active');
tabItems[0].classList.add('active');

/* Swipe between tabs */
let swipeStartX = null, swipeStartY = null;
const tabPages = $('tab-pages');
tabPages.addEventListener('touchstart', e => {
    swipeStartX = e.touches[0].clientX;
    swipeStartY = e.touches[0].clientY;
}, { passive: true });
tabPages.addEventListener('touchend', e => {
    if (swipeStartX === null) return;
    const dx = e.changedTouches[0].clientX - swipeStartX;
    const dy = Math.abs(e.changedTouches[0].clientY - swipeStartY);
    if (Math.abs(dx) > 60 && dy < 80) {
        if (dx < 0 && currentIdx < pages.length - 1) switchTab(currentIdx + 1, 'swipe');
        else if (dx > 0 && currentIdx > 0)           switchTab(currentIdx - 1, 'swipe');
    }
    swipeStartX = null;
}, { passive: true });

/* ═══════════════════════════════════════════════════════════════════
   ① TRACKPAD
═══════════════════════════════════════════════════════════════════ */
const trackpad = $('trackpad');
const canvas   = $('trackpad-canvas');
const ctx      = canvas.getContext('2d');

let sensitivity = 1.5;
let lastX = null, lastY = null;
let touchStart = null;
let pendingDx = 0, pendingDy = 0;
let looping = false;
let trails = [];

function resizeCanvas() {
    canvas.width  = trackpad.offsetWidth;
    canvas.height = trackpad.offsetHeight;
}
resizeCanvas();
window.addEventListener('resize', resizeCanvas);

// Trail drawing
function drawTrails() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    trails = trails.filter(t => t.life > 0);
    trails.forEach(t => {
        ctx.beginPath();
        ctx.arc(t.x, t.y, t.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(var(--aRGB, 99,102,241), ${t.life * 0.15})`;
        // Use computed style for color
        const aRGB = getComputedStyle(document.documentElement)
                         .getPropertyValue('--aRGB').trim() || '99,102,241';
        ctx.fillStyle = `rgba(${aRGB}, ${t.life * 0.15})`;
        ctx.fill();
        t.life -= 0.06;
        t.r    += 0.3;
    });
    if (trails.length) requestAnimationFrame(drawTrails);
}

function movementLoop() {
    if (pendingDx !== 0 || pendingDy !== 0) {
        socket.emit('mousemove', { dx: pendingDx * sensitivity, dy: pendingDy * sensitivity });
        pendingDx = 0; pendingDy = 0;
    }
    if (looping) requestAnimationFrame(movementLoop);
}

trackpad.addEventListener('touchstart', e => {
    e.preventDefault();
    trackpad.classList.add('touching');
    $('trackpad-hint').style.opacity = '0';
    if (e.touches.length === 1) {
        lastX = e.touches[0].clientX;
        lastY = e.touches[0].clientY;
        touchStart = { x: lastX, y: lastY, t: Date.now() };
        if (!looping) { looping = true; requestAnimationFrame(movementLoop); }
    }
}, { passive: false });

trackpad.addEventListener('touchmove', e => {
    e.preventDefault();
    const rect = trackpad.getBoundingClientRect();
    if (e.touches.length === 1 && lastX !== null) {
        const nx = e.touches[0].clientX, ny = e.touches[0].clientY;
        pendingDx += nx - lastX;
        pendingDy += ny - lastY;
        // Add trail particle
        trails.push({ x: nx - rect.left, y: ny - rect.top, r: 4, life: 1 });
        if (trails.length === 1) requestAnimationFrame(drawTrails);
        lastX = nx; lastY = ny;
    } else if (e.touches.length === 2) {
        const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        if (lastY !== null) {
            const dy = cy - lastY;
            if (Math.abs(dy) > 2) { socket.emit('scroll', { dy }); lastY = cy; }
        } else lastY = cy;
    }
}, { passive: false });

trackpad.addEventListener('touchend', e => {
    e.preventDefault();
    trackpad.classList.remove('touching');
    setTimeout(() => { $('trackpad-hint').style.opacity = ''; }, 1200);
    looping = false;

    if (touchStart) {
        const dx = Math.abs((lastX || 0) - touchStart.x);
        const dy = Math.abs((lastY || 0) - touchStart.y);
        const dt = Date.now() - touchStart.t;
        if (dt < 220 && dx < 8 && dy < 8) {
            socket.emit('click', { button: 'left' }); haptic('light');
        }
    }
    lastX = lastY = touchStart = null;
    pendingDx = pendingDy = 0;
}, { passive: false });

$('sensitivity-slider').addEventListener('input', e => {
    sensitivity = parseFloat(e.target.value);
});

// Click buttons
$('btn-left-click').addEventListener('click', () => { socket.emit('click', { button: 'left' }); haptic('light'); });
$('btn-dbl-click').addEventListener('click', () => { socket.emit('click', { button: 'left', double: true }); haptic('medium'); });
$('btn-right-click').addEventListener('click', () => { socket.emit('click', { button: 'right' }); haptic('medium'); });

// Space + system shortcuts
$('btn-space-left').addEventListener('click', () => { socket.emit('shortcut', { key: 'left', modifier: 'control' }); haptic('medium'); toast('◀ Previous Space'); });
$('btn-space-right').addEventListener('click', () => { socket.emit('shortcut', { key: 'right', modifier: 'control' }); haptic('medium'); toast('Next Space ▶'); });
$('btn-mission').addEventListener('click', () => { socket.emit('system', { action: 'mission' }); haptic('medium'); toast('Mission Control 🪟'); });
$('btn-launchpad').addEventListener('click', () => { socket.emit('system', { action: 'launchpad' }); haptic('medium'); toast('Launchpad 🚀'); });
$('btn-spotlight').addEventListener('click', () => { socket.emit('system', { action: 'spotlight' }); haptic('medium'); toast('Spotlight 🔍'); });

// Keyboard
const kbInput = $('keyboard-input');
kbInput.addEventListener('input', () => {
    if (kbInput.value.length > 0) {
        socket.emit('type', { key: kbInput.value.slice(-1) });
        setTimeout(() => { kbInput.value = ''; }, 10);
    }
});
$('btn-enter').addEventListener('click', () => { socket.emit('type', { key: 'enter' }); haptic('light'); });
$('btn-backspace').addEventListener('click', () => { socket.emit('type', { key: 'backspace' }); haptic('light'); });

// CMD shortcut chips
document.querySelectorAll('.shortcut-chip').forEach(chip => {
    chip.addEventListener('click', () => {
        const key = chip.dataset.cmd;
        socket.emit('cmd-shortcut', { key });
        haptic('medium');
        toast(`⌘${key.toUpperCase()}`);
    });
});

/* ═══════════════════════════════════════════════════════════════════
   ② NOW PLAYING
═══════════════════════════════════════════════════════════════════ */
let nowPlayingTimer = null;

async function loadNowPlaying() {
    try {
        const res  = await fetch('/now-playing');
        const data = await res.json();
        const vinyl = $('vinyl');

        if (data.playing) {
            $('track-title').textContent  = data.title  || '—';
            $('track-artist').textContent = data.artist || '';
            $('track-meta').textContent   = `${data.album || ''} · ${data.source || ''}`;
            vinyl.classList.add('playing');
            $('now-emoji').textContent = data.source === 'Spotify' ? '🎵' : '🎶';
        } else {
            $('track-title').textContent  = 'Nothing Playing';
            $('track-artist').textContent = 'Open Spotify or Apple Music';
            $('track-meta').textContent   = '';
            vinyl.classList.remove('playing');
        }
    } catch {}
}

// Auto-refresh every 5s when on music tab
function startNowPlayingPoll() {
    loadNowPlaying();
    nowPlayingTimer = setInterval(loadNowPlaying, 5000);
}
function stopNowPlayingPoll() { clearInterval(nowPlayingTimer); }

$('btn-play-pause').addEventListener('click', () => { socket.emit('media', { action: 'play' }); haptic('medium'); setTimeout(loadNowPlaying, 700); });
$('btn-prev').addEventListener('click', () => { socket.emit('media', { action: 'prev' }); haptic('medium'); setTimeout(loadNowPlaying, 700); });
$('btn-next').addEventListener('click', () => { socket.emit('media', { action: 'next' }); haptic('medium'); setTimeout(loadNowPlaying, 900); });

let volDebounce;
$('vol-slider').addEventListener('input', e => {
    clearTimeout(volDebounce);
    const v = parseInt(e.target.value);
    volDebounce = setTimeout(() => { socket.emit('set-volume', { level: v }); }, 120);
});

/* ═══════════════════════════════════════════════════════════════════
   ③ APP LAUNCHER
═══════════════════════════════════════════════════════════════════ */
const emojiMap = {
    safari:'🌐', 'google chrome':'🔵', firefox:'🦊', arc:'🌈',
    spotify:'🎵', music:'🎶', podcasts:'🎙️', garageband:'🎸',
    mail:'📧', messages:'💬', facetime:'📹', slack:'💬', discord:'🎮', teams:'📊',
    calendar:'📅', reminders:'✅', notes:'📝', stickies:'📌',
    pages:'📄', numbers:'📊', keynote:'📽️',
    xcode:'🛠️', terminal:'⬛', 'visual studio code':'💻', cursor:'🖊️',
    finder:'📁', preview:'🖼️', photos:'📷', 'final cut pro':'🎬',
    'system preferences':'⚙️', 'system settings':'⚙️',
    zoom:'📹', figma:'🎨', notion:'📓', 'obsidian':'🔮',
};
function getEmoji(name) {
    const l = name.toLowerCase();
    for (const [k, v] of Object.entries(emojiMap)) if (l.includes(k)) return v;
    return '🖥️';
}

let allApps = [];
async function loadApps() {
    const grid = $('app-grid');
    if (allApps.length) { renderApps(allApps); return; }
    grid.innerHTML = '<div class="empty-state">Loading… 🚀</div>';
    try {
        const res = await fetch('/apps');
        const data = await res.json();
        allApps = data.apps;
        renderApps(allApps);
    } catch { grid.innerHTML = '<div class="empty-state">Failed to load 😢</div>'; }
}
function renderApps(list) {
    const grid = $('app-grid');
    const q = ($('app-search').value || '').toLowerCase();
    const filtered = list.filter(a => a.toLowerCase().includes(q));
    if (!filtered.length) { grid.innerHTML = '<div class="empty-state">No apps found</div>'; return; }
    grid.innerHTML = '';
    filtered.forEach(name => {
        const tile = document.createElement('button');
        tile.className = 'app-tile';
        tile.innerHTML = `<span class="app-tile-icon">${getEmoji(name)}</span><span class="app-tile-name">${name}</span>`;
        tile.addEventListener('click', () => {
            socket.emit('launch-app', { name }); haptic('medium'); toast(`Opening ${name} 🚀`);
        });
        grid.appendChild(tile);
    });
}

$('app-search').addEventListener('input', () => renderApps(allApps));
$('app-search').addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
$('btn-refresh-apps').addEventListener('click', () => { allApps = []; loadApps(); haptic('light'); });

/* ═══════════════════════════════════════════════════════════════════
   ④ SYSTEM
═══════════════════════════════════════════════════════════════════ */
async function loadSystemInfo() {
    try {
        const res  = await fetch('/system-info');
        const data = await res.json();
        $('stat-disk').textContent    = data.diskFree || '—';
        $('stat-cpu').textContent     = data.cpu != null ? `${Math.round(data.cpu)}%` : '—';
        $('stat-ram').textContent     = data.ramUsed != null ? `${data.ramUsed}%` : '—';
        $('stat-uptime').textContent  = data.uptime || '—';
        $('vol-slider').value         = data.volume ?? 50;
    } catch {}
}

// System action tiles
document.querySelectorAll('.sys-tile').forEach(tile => {
    tile.addEventListener('click', () => {
        const action = tile.dataset.action;
        socket.emit('system', { action }); haptic('heavy');
        const labels = {
            lock:'🔒 Locking…', sleep:'💤 Sleeping…', screenshot:'📸 Screenshot!',
            screenshot_area:'✂️ Crop screenshot!', mission:'Mission Control 🪟',
            spotlight:'Spotlight 🔍', launchpad:'Launchpad 🚀', notification:'🔔 Notifications',
            screensaver:'🌌 Screen Saver started', empty_trash:'🗑️ Emptying Trash…', mute_mic:'🎤 Mic toggled',
            eject_drives:'⏏️ Ejecting all drives…', display_sleep:'🖥️ Sleeping displays…', restart:'🔄 Restarting Mac…',
            brightness_up:'☀️ Brighter', brightness_down:'🌑 Dimmer',
            dark_mode:'🌗 Toggled Dark Mode', hidden_files:'🙈 Toggled Hidden Files', force_quit:'🛑 Opened Force Quit',
            minimize_all:'📉 Minimized windows', show_desktop:'🖥️ Desktop shown', open_downloads:'📂 Opened Downloads',
            open_settings:'⚙️ Opened Settings', ping_mac:'🔊 Pinging Mac…', clear_clipboard:'🧹 Clipboard cleared!',
            read_clipboard:'📖 Reading clipboard…', delete_selected:'🗑️ Sent to Trash', zoom_in:'🔍 Zoomed In',
            zoom_out:'🔎 Zoomed Out', invert_colors:'🎨 Colors Inverted',
            close_window:'✖️ Closed Window', quit_active_app:'🚪 Quit App', toggle_fullscreen:'🎞️ Toggled Fullscreen',
            new_finder:'📁 New Finder Window', web_search:'🌐 Opened Browser', paste_mac:'📋 Pasted from Clipboard',
            open_calculator:'🧮 Opened Calculator', activity_monitor:'📊 Opened Activity Monitor',
            toggle_mute:'🔇 Toggled Mute', speak_time:'🕒 Speaking Time',
            key_cut:'✂️ Cut', key_copy:'📄 Copied', key_paste:'📋 Pasted', key_undo:'↩️ Undo',
            key_redo:'↪️ Redo', key_select_all:'🔠 Selected All', key_del_fwd:'🗑️ Forward Delete',
            key_find:'🔍 Find', key_save:'💾 Saved', key_print:'🖨️ Print Dialog',
            key_new_tab:'➕ New Tab', key_refresh:'🔄 Refreshed', key_pg_up:'🔼 Page Up',
            key_pg_dn:'🔽 Page Down', key_home:'⏭️ Scrolled Top', key_end:'⏮️ Scrolled Bottom',
            key_zoom_in:'🔍 Zoomed In', key_zoom_out:'🔎 Zoomed Out', key_zoom_reset:'⭕ Reset Zoom',
            key_hide_app:'🙈 App Hidden', key_hide_others:'👻 Others Hidden', key_next_win:'🔄 Next Window',
            toggle_dock:'🪄 Toggled Dock', toggle_menu_bar:'🪄 Toggled Menu Bar',
            vol_max:'🔊 Volume Max', vol_min:'🔉 Volume Low', log_out:'👋 Logging Out',
            open_siri:'🤖 Opened Siri', start_dictation:'🎙️ Started Dictation', say_joke:'😂 Haha',
            num_1:'1', num_2:'2', num_3:'3', num_4:'4', num_5:'5', num_6:'6', num_7:'7', num_8:'8', num_9:'9', num_0:'0',
            num_dot:'.', num_eq:'=', num_add:'+', num_sub:'−', num_mul:'×', num_div:'÷',
            num_enter:'⏎ Enter', num_esc:'⎋ Esc', num_tab:'⇥ Tab', num_space:'␣ Space', num_del:'⌫ Delete', num_caps:'⇪ Caps', num_screenshot:'📸 Screenshot',
            fmt_bold:'🅱️ Bold', fmt_italic:'ℹ️ Italic', fmt_underline:'🇺 Underline', fmt_align_left:'⬅️ Left', fmt_align_center:'↔️ Center', fmt_align_right:'➡️ Right',
            fnd_new_folder:'📂 New Folder', fnd_get_info:'ℹ️ Get Info', fnd_duplicate:'👯 Duplicated', fnd_del_imm:'🔥 Deleted', fnd_connect_server:'🌍 Connect Server',
            web_yt:'▶️ YouTube', web_nf:'🍿 Netflix', web_rd:'👽 Reddit', web_tw:'🐦 Twitter', web_gm:'✉️ Gmail', web_cg:'🤖 ChatGPT', web_gh:'🐙 GitHub', web_amz:'🛒 Amazon',
            adm_dock:'🪄 Restarted Dock', adm_finder:'🪄 Restarted Finder', adm_menu:'🪄 Restarted Menu', adm_ip:'🌐 Speaking IP', adm_cpu:'💻 Speaking CPU',
            adm_lock:'🔒 Screen Locked', adm_net:'🛜 Network Settings', adm_bt:'🦷 Bluetooth Settings', adm_disp:'🖥️ Display Settings'
        };
        toast(labels[action] || action);
    });
});



// Clipboard
$('btn-clip-push').addEventListener('click', async () => {
    const text = $('clip-text').value.trim();
    if (!text) { toast('Nothing to send'); return; }
    try {
        await fetch('/clipboard', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
        haptic('medium'); toast('📋 Sent to Mac clipboard!');
    } catch { toast('Failed 😢'); }
});
$('btn-clip-pull').addEventListener('click', async () => {
    try {
        const res  = await fetch('/clipboard');
        const data = await res.json();
        $('clip-text').value = data.text || '';
        haptic('light'); toast('📥 Pulled from Mac!');
    } catch { toast('Failed 😢'); }
});
// Allow scrolling in clip-text
$('clip-text').addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
$('clip-text').addEventListener('touchmove', e => e.stopPropagation(), { passive: true });

// TTS / Speak
$('btn-speak').addEventListener('click', () => {
    const text = $('tts-text').value.trim();
    if (!text) return;
    socket.emit('speak', { text });
    haptic('medium');
    toast('🗣️ Speaking…');
    $('tts-text').value = '';
});

/* ═══════════════════════════════════════════════════════════════════
   ⑤ MACROS
═══════════════════════════════════════════════════════════════════ */
document.querySelectorAll('.macro-tile').forEach(tile => {
    tile.addEventListener('click', () => {
        const name = tile.dataset.macro;
        socket.emit('macro', { name }); haptic('heavy');
        tile.classList.add('running');
        setTimeout(() => tile.classList.remove('running'), 2500);
        const labels = {
            morning:'🌅 Morning Mode activated!', focus:'🎯 Focus Mode on!',
            present:'📽️ Opening Keynote!', dnd:'🤫 Do Not Disturb toggled!',
            caffeine:'☕ Staying awake for 1hr!', open_browser:'🌐 Safari launched!',
            terminal:'⬛ Terminal opened!', quick_note:'📝 Created Note', new_email:'✉️ Drafted Email',
            new_event:'📅 Calendar opened', screen_record:'📹 Screen Record started', focus_timer:'⏱️ Focus Timer (25m) started!'
        };
        toast(labels[name] || '✨ Running macro…');
    });
});

// Custom command
$('btn-run-custom').addEventListener('click', () => {
    const cmd = $('custom-cmd').value.trim();
    if (!cmd) { toast('Enter a command first'); return; }
    socket.emit('macro', { name: 'custom', custom: cmd });
    haptic('heavy'); toast('⚡ Running command…');
    const out = $('macro-output');
    out.textContent = 'Running…';
    out.classList.add('visible');
});
socket.on('macro-result', ({ out, err }) => {
    const el = $('macro-output');
    el.textContent = err ? `❌ ${err}` : (out || '✅ Done (no output)');
    el.classList.add('visible');
});

// Allow scroll + typing in custom cmd input
$('custom-cmd').addEventListener('touchstart', e => e.stopPropagation(), { passive: true });

/* ─── Page visibility / tab switch cleanup ──────────────────────────────────── */
const origSwitch = switchTab;
window.switchTab = (idx, src) => {
    if (idx === 1) startNowPlayingPoll();
    else stopNowPlayingPoll();
    origSwitch(idx, src);
};
// Patch tab items
document.querySelectorAll('.tab-item').forEach((btn, i) => {
    btn.addEventListener('click', (e) => {
        window.switchTab(i, btn);
        haptic('light');
    });
});
if(tabItems.length) window.switchTab(0, tabItems[0]);

/* ─── Live Screen ────────────────────────────────────────────── */
const btnLiveScreen = $('btn-live-screen');
const btnCloseScreen = $('btn-close-screen');
const screenModal = $('screen-modal');
const screenImg = $('screen-img');

if (btnLiveScreen) {
    btnLiveScreen.addEventListener('click', () => {
        haptic('heavy');
        screenModal.classList.remove('hidden');
        // Point the image source directly to our high-speed FFmpeg MJPEG stream
        screenImg.src = '/live-stream?t=' + Date.now();
    });
}

if (btnCloseScreen) {
    btnCloseScreen.addEventListener('click', () => {
        haptic('light');
        screenModal.classList.add('hidden');
        // Clear src to immediately close the HTTP connection and stop ffmpeg
        screenImg.removeAttribute('src'); 
    });
}
