
'use strict';

const $ = id => document.getElementById(id);
const avatars = ['🐸','🐱','🦊','🐼','🐙','👻','🐥','🐵'];

const difficulties = {
    easy: 'Fácil',
    medium: 'Media',
    hard: 'Difícil'
};

const S = {
    socket: null,
    identity: null,
    state: null,
    avatar: avatars[0],
    offset: 0,
    model: null,
    loading: false,
    modelError: false,
    screen: 'welcome',
    ink: [],
    dirty: false,
    version: 0,
    busy: false,
    erase: false,
    epoch: 0,
    point: null,
    roundId: null,
    clipKey: null,
    clipIndex: 0,
    clipEvents: 0,
    muted: false
};

let saved = {};

try {
    saved = JSON.parse(sessionStorage.getItem('trazo.identity') || '{}');
} catch {}

let toastTimer, connectTimer, modelAttempt = 0, audio;

const canvas = $('canvas');
const ctx = canvas.getContext('2d', {willReadFrequently: true});
const replay = $('replayCanvas');
const rc = replay.getContext('2d');

// ==================================================
// FUNCIONES GENERALES
// ==================================================

function el(tag, cls, text) {
    const e = document.createElement(tag);

    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;

    return e;
}

function show(id) {
    if (S.screen === id) return;

    document.querySelectorAll('.screen').forEach(e => {
        e.hidden = e.id !== id;
    });

    S.screen = id;

    $('exit').hidden = ['welcome', 'home'].includes(id);

    window.scrollTo(0, 0);
}

function toast(msg) {
    $('toast').textContent = msg;
    $('toast').hidden = false;

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
        $('toast').hidden = true;
    }, 4200);
}

function send(type, extra = {}) {
    if (S.socket?.readyState !== WebSocket.OPEN) return false;

    S.socket.send(JSON.stringify({type, ...extra}));

    return true;
}

function serverTime() {
    return Date.now() + S.offset;
}

// ==================================================
// WEBSOCKET
// ==================================================

function connect() {
    clearTimeout(connectTimer);

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';

    S.socket = new WebSocket(
        window.TRAZO_WS || `${protocol}//${location.host}/ws`
    );

    $('net').textContent = 'Conectando…';
    $('net').classList.add('off');

    S.socket.onopen = () => {
        $('net').textContent = 'En línea';
        $('net').classList.remove('off');

        if (saved.name) send('hello', saved);
    };

    S.socket.onmessage = e => {
        try {
            onMessage(JSON.parse(e.data));
        } catch (err) {
            console.error(err);
            toast('Error al procesar un mensaje.');
        }
    };

    S.socket.onclose = () => {
        $('net').textContent = 'Reconectando…';
        $('net').classList.add('off');

        connectTimer = setTimeout(connect, 1800);
    };

    S.socket.onerror = () => {};
}

function onMessage(m) {
    if (m.type === 'hello') {
        S.offset = m.now - Date.now();
    }

    if (m.type === 'pong') {
        S.offset = m.now - (m.sent + Date.now()) / 2;
        return;
    }

    switch (m.type) {
        case 'identity':
            S.identity = m;

            saved = {
                token: m.token,
                name: m.name,
                avatar: m.avatar
            };

            try {
                sessionStorage.setItem(
                    'trazo.identity',
                    JSON.stringify(saved)
                );
            } catch {}

            $('hi').textContent = m.name;

            S.state = null;

            show('home');

            loadModel();

            send('model', {ready: !!S.model});

            break;

        case 'rooms':
            renderRooms(m.rooms);
            break;

        case 'state':
            S.offset = m.now - Date.now();
            renderState(m);
            break;

        case 'guess':
            if (
                S.roundId === m.roundId &&
                S.screen === 'draw'
            ) {
                displayGuess(m);
            }
            break;

        case 'restore':
            if (S.roundId === m.roundId) {
                blank(ctx);

                $('guessLog').replaceChildren();

                m.events.forEach(e => {
                    if (e.kind === 'guess') {
                        displayGuess(e, true);
                    } else {
                        paint(ctx, e);
                    }
                });

                S.dirty = true;
                S.version++;
            }
            break;

        case 'left':
            S.state = null;
            S.roundId = null;
            S.ink = [];

            show('home');
            send('list');

            break;

        case 'history':
            renderHistory(m.items);
            break;

        case 'error':
            toast(m.message);
            break;
    }
}

// ==================================================
// CARGA DE DOODLENET
// ==================================================


async function loadModel() {

    if (S.model) {
        send('model', {ready: true});
        return;
    }

    if (S.loading) return;

    S.loading = true;
    S.modelError = false;

    modelStatus();

    try {

        S.model = await openClip();

        send('model', {ready: true});

    } catch (error) {

        console.error(error);

        S.modelError = true;

        send('model', {ready: false});

        toast('Error cargando CLIP: ' + error.message);

    } finally {

        S.loading = false;

        modelStatus();

        if (S.state?.phase === 'LOBBY') {
            renderLobby(S.state);
        }
    }
}


function modelStatus() {
    $('modelStatus').textContent = S.model
        ? '✦ IA preparada'
        : S.modelError
            ? 'IA no disponible · pulsa para reintentar'
            : 'IA cargando…';

    $('modelStatus').style.background = S.model
        ? 'var(--green)'
        : S.modelError
            ? 'var(--pink)'
            : 'var(--yellow)';

    $('retryModel').hidden = !S.modelError;
}

$('modelStatus').addEventListener('click', () => {
    if (S.modelError) loadModel(true);
});

$('retryModel').onclick = () => loadModel(true);

// ==================================================
// SALAS PUBLICAS
// ==================================================

function renderRooms(rooms) {
    const out = $('rooms');

    out.replaceChildren();

    if (!rooms.length) {
        out.append(
            el('p', '', 'No hay salas públicas. ¡Crea la primera!')
        );

        return;
    }

    rooms.forEach(r => {
        const row = el('div', 'room-item');
        const info = el('div');

        info.append(
            el('strong', '', r.name),
            el(
                'span',
                'sub',
                `${difficulties[r.difficulty]} · ${r.seconds}s · ${r.count}/${r.max} jugadores`
            )
        );

        const b = el('button', 'small secondary', 'Unirme');

        b.onclick = () => send('join', {code: r.code});

        row.append(info, b);
        out.append(row);
    });
}

// ==================================================
// HISTORIAL
// ==================================================

function renderHistory(items) {
    const out = $('historyList');

    out.replaceChildren();

    if (!items.length) {
        out.append(
            el('p', '', 'Todavía no tienes partidas terminadas.')
        );
    }

    items.forEach(r => {
        const d = el('div', 'history-row');

        d.append(
            el('strong', '', `${r.nombre} · ${r.puntos} pts`),

            el(
                'span',
                'sub',
                `${difficulties[r.dificultad]} · ${new Date(r.finalizada).toLocaleString('es-ES')}`
            )
        );

        out.append(d);
    });
}

// ==================================================
// ESTADOS DE LA PARTIDA
// ==================================================

function renderState(m) {
    const old = S.state;

    S.state = m;

    if (m.phase === 'LOBBY') {
        show('lobby');
        renderLobby(m);
    }

    if (m.phase === 'DRAW') {
        show('draw');

        if (S.roundId !== m.roundId) {
            S.roundId = m.roundId;
            S.ink = [];
            S.dirty = false;
            S.version++;
            S.epoch++;
            S.point = null;
            S.erase = false;

            tool(false);

            blank(ctx);

            $('guessText').textContent = '¡Enséñame tu dibujo!';

            $('guessLog').replaceChildren();
            $('confidence').textContent = '';
            $('bot').classList.remove('happy');

            $('roundLabel').textContent =
                `RONDA ${m.round} DE ${m.totalRounds}`;

            $('word').textContent = m.word;

            beep(540, .10);
        }

        renderRace(m);
        updateClock();
    }

    if (m.phase === 'REPLAY') {
        show('replay');

        if (
            old?.phase !== 'REPLAY' ||
            old?.roundId !== m.roundId
        ) {
            S.clipKey = null;
            S.clipEvents = 0;

            blank(rc);
        }

        drawReplay();
    }

    if (m.phase === 'SCORES' || m.phase === 'FINAL') {
        show('scores');
        renderScores(m);

        if (
            old?.phase !== m.phase &&
            m.phase === 'FINAL'
        ) {
            celebrate();
        }
    }
}

// ==================================================
// LOBBY
// ==================================================

function renderLobby(m) {
    $('lobbyName').textContent = m.name;

    $('settings').textContent =
        `${difficulties[m.difficulty]} · ${m.seconds} segundos · ${m.totalRounds} rondas · ${m.public ? 'Pública' : 'Privada'}`;

    $('copyCode').textContent = m.code;

    $('lobbyCount').textContent =
        `${m.players.length} en la sala`;

    const out = $('members');

    out.replaceChildren();

    m.players.forEach(p => {
        const card = el('div', 'member');

        card.append(
            el('div', 'avatar', p.avatar),

            el(
                'strong',
                '',
                p.name + (p.id === S.identity.id ? ' (tú)' : '')
            ),

            el(
                'span',
                'sub',

                p.connected
                    ? (
                        p.modelReady
                            ? (
                                p.host
                                    ? '👑 Anfitrión'
                                    : p.ready
                                        ? '✓ Listo'
                                        : 'Esperando…'
                            )
                            : 'Cargando IA…'
                    )
                    : 'Reconectando…'
            )
        );

        out.append(card);
    });

    const me = m.players.find(p => p.id === S.identity.id);

    $('ready').hidden = m.host;

    $('ready').textContent =
        me?.ready ? 'Cancelar listo' : 'Estoy listo';

    $('ready').disabled = !S.model;

    $('start').hidden = !m.host;

    $('start').disabled = !m.players.every(p =>
        p.connected &&
        p.modelReady &&
        (p.host || p.ready)
    );

    $('lobbyInfo').textContent = S.modelError
        ? 'No se ha podido cargar la IA.'
        : !S.model
            ? 'La IA se está preparando.'
            : m.host
                ? 'Invita a tus amigos y empieza cuando estén listos.'
                : 'Espera a que el anfitrión empiece.';

    modelStatus();
}

function renderRace(m) {
    const out = $('race');

    out.replaceChildren();

    m.players.forEach(p => {
        const row = el(
            'div',
            'race-item' + (p.done ? ' done' : '')
        );

        row.append(
            el('span', 'rank-avatar', p.avatar),
            el('div', '', p.name),

            el(
                'span',
                'sub',

                p.done
                    ? '✓ Hecho'
                    : p.connected
                        ? 'Dibujando…'
                        : 'Sin conexión'
            )
        );

        out.append(row);
    });
}

// ==================================================
// LIENZO
// ==================================================

function blank(c) {
    c.fillStyle = '#fff';

    c.fillRect(
        0,
        0,
        c.canvas.width,
        c.canvas.height
    );
}

function paint(c, e) {
    if (e.kind === 'clear') {
        blank(c);
        return;
    }

    if (e.kind !== 'line') return;

    const w = c.canvas.width / 1000;

    c.strokeStyle = e.erase ? '#fff' : '#000';
    c.fillStyle = c.strokeStyle;

    c.lineWidth = e.width * w;
    c.lineCap = 'round';
    c.lineJoin = 'round';

    c.beginPath();

    if (e.x === e.x2 && e.y === e.y2) {
        c.arc(
            e.x * w,
            e.y * w,
            c.lineWidth / 2,
            0,
            Math.PI * 2
        );

        c.fill();
    } else {
        c.moveTo(e.x * w, e.y * w);
        c.lineTo(e.x2 * w, e.y2 * w);
        c.stroke();
    }
}

function canDraw() {
    const m = S.state;

    return S.screen === 'draw' &&
        m?.phase === 'DRAW' &&
        !m.done &&
        serverTime() >= m.start &&
        serverTime() < m.deadline &&
        S.socket?.readyState === WebSocket.OPEN;
}

function point(e) {
    const r = canvas.getBoundingClientRect();

    return {
        x: Math.max(
            0,
            Math.min(
                1000,
                Math.round(
                    (e.clientX - r.left) / r.width * 1000
                )
            )
        ),

        y: Math.max(
            0,
            Math.min(
                1000,
                Math.round(
                    (e.clientY - r.top) / r.height * 1000
                )
            )
        )
    };
}

function addLine(a, b) {
    if (S.erase) S.epoch++;

    const ev = {
        kind: 'line',
        x: a.x,
        y: a.y,
        x2: b.x,
        y2: b.y,
        width: Number($('width').value) * (S.erase ? 2 : 1),
        erase: S.erase
    };

    paint(ctx, ev);

    S.ink.push(ev);
    S.dirty = true;
    S.version++;

    if (S.ink.length >= 60) flush();
}

canvas.addEventListener('pointerdown', e => {
    if (!canDraw() || S.point) return;

    e.preventDefault();

    canvas.setPointerCapture(e.pointerId);

    S.point = {
        ...point(e),
        id: e.pointerId
    };

    addLine(S.point, S.point);
});

canvas.addEventListener('pointermove', e => {
    if (
        !S.point ||
        S.point.id !== e.pointerId ||
        !canDraw()
    ) return;

    const b = point(e);

    addLine(S.point, b);

    S.point = {
        ...b,
        id: e.pointerId
    };
});

function stopPointer(e) {
    if (S.point?.id === e.pointerId) {
        S.point = null;
        flush();
    }
}

[
    'pointerup',
    'pointercancel',
    'lostpointercapture'
].forEach(t => {
    canvas.addEventListener(t, stopPointer);
});

function tool(erase) {
    S.erase = erase;

    $('pen').classList.toggle('active', !erase);
    $('eraser').classList.toggle('active', erase);
}

$('pen').onclick = () => tool(false);

$('eraser').onclick = () => tool(true);

$('clear').onclick = () => {
    if (canDraw()) {
        blank(ctx);

        S.ink.push({kind: 'clear'});

        S.dirty = false;
        S.version++;
        S.epoch++;

        flush();
    }
};

function flush() {
    if (!S.ink.length || !S.roundId) return;

    while (S.ink.length) {
        const batch = S.ink.slice(0, 80);

        if (!send('ink', {
            roundId: S.roundId,
            events: batch
        })) return;

        S.ink.splice(0, batch.length);
    }
}

// ==================================================
// PREPARACION DE IMAGENES PARA DOODLENET
// ==================================================


// MOTOR DE INTELIGENCIA ARTIFICIAL CLIP

function openClip() {

    return new Promise((resolve, reject) => {

        const worker = new Worker(
            '/clip-worker.js',
            {type: 'module'}
        );

        let pending = null;
        let nextId = 0;
        let broken = false;

        const timeout = setTimeout(() => {
            fail(new Error('Tiempo de carga agotado'));
        }, 300000);

        function fail(error) {

            broken = true;

            clearTimeout(timeout);

            if (pending) {

                clearTimeout(pending.timer);
                pending.reject(error);

                pending = null;
            }

            worker.terminate();

            reject(error);
        }

        worker.onerror = e => {
            fail(new Error(e.message || 'Error del worker'));
        };

        worker.onmessage = ({data: m}) => {

            if (m.type === 'status') {

                $('modelStatus').textContent = m.message;

            }

            if (m.type === 'error') {

                const error = new Error(m.message);

                if (pending && pending.id === m.id) {

                    clearTimeout(pending.timer);

                    pending.reject(error);

                    pending = null;

                } else if (m.id == null) {

                    fail(error);

                }

                return;
            }

            if (m.type === 'ready') {

                clearTimeout(timeout);

                console.info(
                    'CLIP preparado:',
                    m.device,
                    m.categories + ' categorías'
                );

                resolve({

                    predict(image) {

                        return new Promise((res, rej) => {

                            if (broken || pending) {
                                rej(new Error('CLIP no disponible'));
                                return;
                            }

                            const id = ++nextId;

                            const timer = setTimeout(() => {
                                fail(new Error(
                                    'CLIP no responde'
                                ));
                            }, 30000);

                            pending = {
                                id,
                                resolve: res,
                                reject: rej,
                                timer
                            };

                            worker.postMessage({
                                type: 'predict',
                                id,
                                pixels: image.data.buffer,
                                width: image.width,
                                height: image.height
                            }, [image.data.buffer]);

                        });
                    }
                });
            }

            if (
                m.type === 'result' &&
                pending?.id === m.id
            ) {

                const job = pending;
                pending = null;

                clearTimeout(job.timer);

                job.resolve(m);
            }
        };

        worker.postMessage({type: 'init'});
    });
}

// Preparar el dibujo igual que en nuestra prueba de CLIP.

const sample = document.createElement('canvas');

sample.width = 224;
sample.height = 224;

const sc = sample.getContext('2d', {
    willReadFrequently: true
});

function prepareClip() {

    const w = canvas.width;
    const h = canvas.height;

    const pixels = ctx.getImageData(0, 0, w, h).data;

    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    let ink = 0;

    for (let y = 0; y < h; y++) {

        for (let x = 0; x < w; x++) {

            if (pixels[(y * w + x) * 4] < 180) {

                minX = Math.min(minX, x);
                minY = Math.min(minY, y);

                maxX = Math.max(maxX, x);
                maxY = Math.max(maxY, y);

                ink++;
            }
        }
    }

    if (ink < 40) return null;

    const cw = maxX - minX + 1;
    const ch = maxY - minY + 1;
    const scale = 190 / Math.max(cw, ch);

    sc.fillStyle = '#fff';
    sc.fillRect(0, 0, 224, 224);

    sc.drawImage(
        canvas,
        minX, minY, cw, ch,
        (224 - cw * scale) / 2,
        (224 - ch * scale) / 2,
        cw * scale,
        ch * scale
    );

    return sc.getImageData(0, 0, 224, 224);
}

async function classify() {

    if (
        !canDraw() ||
        !S.model ||
        S.busy ||
        !S.dirty
    ) return;

    S.dirty = false;
    S.busy = true;

    const round = S.roundId;
    const epoch = S.epoch;

    try {

        const image = prepareClip();

        if (!image) return;

        flush();

        const result = await S.model.predict(image);

        if (
            !canDraw() ||
            round !== S.roundId ||
            epoch !== S.epoch
        ) return;

        console.log(
            'CLIP: ' + Math.round(result.ms) + ' ms'
        );

        console.table(result.results);

        const best = result.results[0];

        if (
            best &&
            Number.isFinite(best.confidence)
        ) {

            send('guess', {
                roundId: round,
                label: best.label,
                confidence: best.confidence
            });

        }

    } catch (error) {

        console.error('Error CLIP:', error);

        if (canDraw() && round === S.roundId) {

            $('guessText').textContent =
                'Error de reconocimiento. Revisa la consola.';
        }

    } finally {

        S.busy = false;
    }
}


const GUESS_ES = {
    "aircraft carrier": "portaaviones",
    "airplane": "avión",
    "alarm clock": "despertador",
    "ambulance": "ambulancia",
    "angel": "ángel",
    "animal migration": "migración animal",
    "ant": "hormiga",
    "anvil": "yunque",
    "apple": "manzana",
    "arm": "brazo",
    "asparagus": "espárrago",
    "axe": "hacha",
    "backpack": "mochila",
    "banana": "plátano",
    "bandage": "venda",
    "barn": "granero",
    "baseball": "pelota de béisbol",
    "baseball bat": "bate de béisbol",
    "basket": "cesta",
    "basketball": "balón de baloncesto",
    "bat": "murciélago",
    "bathtub": "bañera",
    "beach": "playa",
    "bear": "oso",
    "beard": "barba",
    "bed": "cama",
    "bee": "abeja",
    "belt": "cinturón",
    "bench": "banco",
    "bicycle": "bicicleta",
    "binoculars": "prismáticos",
    "bird": "pájaro",
    "birthday cake": "tarta de cumpleaños",
    "blackberry": "mora",
    "blueberry": "arándano",
    "book": "libro",
    "boomerang": "bumerán",
    "bottlecap": "tapón de botella",
    "bowtie": "pajarita",
    "bracelet": "pulsera",
    "brain": "cerebro",
    "bread": "pan",
    "bridge": "puente",
    "broccoli": "brócoli",
    "broom": "escoba",
    "bucket": "cubo",
    "bulldozer": "excavadora",
    "bus": "autobús",
    "bush": "arbusto",
    "butterfly": "mariposa",
    "cactus": "cactus",
    "cake": "pastel",
    "calculator": "calculadora",
    "calendar": "calendario",
    "camel": "camello",
    "camera": "cámara",
    "camouflage": "camuflaje",
    "campfire": "hoguera",
    "candle": "vela",
    "cannon": "cañón",
    "canoe": "canoa",
    "car": "coche",
    "carrot": "zanahoria",
    "castle": "castillo",
    "cat": "gato",
    "ceiling fan": "ventilador de techo",
    "cell phone": "móvil",
    "cello": "violonchelo",
    "chair": "silla",
    "chandelier": "lámpara de araña",
    "church": "iglesia",
    "circle": "círculo",
    "clarinet": "clarinete",
    "clock": "reloj",
    "cloud": "nube",
    "coffee cup": "taza de café",
    "compass": "brújula",
    "computer": "ordenador",
    "cookie": "galleta",
    "cooler": "nevera portátil",
    "couch": "sofá",
    "cow": "vaca",
    "crab": "cangrejo",
    "crayon": "cera de colores",
    "crocodile": "cocodrilo",
    "crown": "corona",
    "cruise ship": "crucero",
    "cup": "taza",
    "diamond": "diamante",
    "dishwasher": "lavavajillas",
    "diving board": "trampolín",
    "dog": "perro",
    "dolphin": "delfín",
    "donut": "dónut",
    "door": "puerta",
    "dragon": "dragón",
    "dresser": "cómoda",
    "drill": "taladro",
    "drums": "batería",
    "duck": "pato",
    "dumbbell": "mancuerna",
    "ear": "oreja",
    "elbow": "codo",
    "elephant": "elefante",
    "envelope": "sobre",
    "eraser": "goma de borrar",
    "eye": "ojo",
    "eyeglasses": "gafas",
    "face": "cara",
    "fan": "ventilador",
    "feather": "pluma",
    "fence": "valla",
    "finger": "dedo",
    "fire hydrant": "boca de incendios",
    "fireplace": "chimenea",
    "firetruck": "camión de bomberos",
    "fish": "pez",
    "flamingo": "flamenco",
    "flashlight": "linterna",
    "flip flops": "chanclas",
    "floor lamp": "lámpara de pie",
    "flower": "flor",
    "flying saucer": "platillo volante",
    "foot": "pie",
    "fork": "tenedor",
    "frog": "rana",
    "frying pan": "sartén",
    "garden": "jardín",
    "garden hose": "manguera",
    "giraffe": "jirafa",
    "goatee": "perilla",
    "golf club": "palo de golf",
    "grapes": "uvas",
    "grass": "hierba",
    "guitar": "guitarra",
    "hamburger": "hamburguesa",
    "hammer": "martillo",
    "hand": "mano",
    "harp": "arpa",
    "hat": "sombrero",
    "headphones": "auriculares",
    "hedgehog": "erizo",
    "helicopter": "helicóptero",
    "helmet": "casco",
    "hexagon": "hexágono",
    "hockey puck": "disco de hockey",
    "hockey stick": "palo de hockey",
    "horse": "caballo",
    "hospital": "hospital",
    "hot air balloon": "globo aerostático",
    "hot dog": "perrito caliente",
    "hot tub": "bañera de hidromasaje",
    "hourglass": "reloj de arena",
    "house": "casa",
    "house plant": "planta de interior",
    "hurricane": "huracán",
    "ice cream": "helado",
    "jacket": "chaqueta",
    "jail": "cárcel",
    "kangaroo": "canguro",
    "key": "llave",
    "keyboard": "teclado",
    "knee": "rodilla",
    "knife": "cuchillo",
    "ladder": "escalera",
    "lantern": "farol",
    "laptop": "portátil",
    "leaf": "hoja",
    "leg": "pierna",
    "light bulb": "bombilla",
    "lighter": "mechero",
    "lighthouse": "faro",
    "lightning": "rayo",
    "line": "línea",
    "lion": "león",
    "lipstick": "pintalabios",
    "lobster": "langosta",
    "lollipop": "piruleta",
    "mailbox": "buzón",
    "map": "mapa",
    "marker": "rotulador",
    "matches": "cerillas",
    "megaphone": "megáfono",
    "mermaid": "sirena",
    "microphone": "micrófono",
    "microwave": "microondas",
    "monkey": "mono",
    "moon": "luna",
    "mosquito": "mosquito",
    "motorbike": "moto",
    "mountain": "montaña",
    "mouse": "ratón",
    "moustache": "bigote",
    "mouth": "boca",
    "mug": "taza",
    "mushroom": "seta",
    "nail": "clavo",
    "necklace": "collar",
    "nose": "nariz",
    "ocean": "océano",
    "octagon": "octógono",
    "octopus": "pulpo",
    "onion": "cebolla",
    "oven": "horno",
    "owl": "búho",
    "paint can": "bote de pintura",
    "paintbrush": "pincel",
    "palm tree": "palmera",
    "panda": "panda",
    "pants": "pantalones",
    "paper clip": "clip",
    "parachute": "paracaídas",
    "parrot": "loro",
    "passport": "pasaporte",
    "peanut": "cacahuete",
    "pear": "pera",
    "peas": "guisantes",
    "pencil": "lápiz",
    "penguin": "pingüino",
    "piano": "piano",
    "pickup truck": "camioneta",
    "picture frame": "marco de fotos",
    "pig": "cerdo",
    "pillow": "almohada",
    "pineapple": "piña",
    "pizza": "pizza",
    "pliers": "alicates",
    "police car": "coche de policía",
    "pond": "estanque",
    "pool": "piscina",
    "popsicle": "polo de hielo",
    "postcard": "postal",
    "potato": "patata",
    "power outlet": "enchufe",
    "purse": "bolso",
    "rabbit": "conejo",
    "raccoon": "mapache",
    "radio": "radio",
    "rain": "lluvia",
    "rainbow": "arcoíris",
    "rake": "rastrillo",
    "remote control": "mando a distancia",
    "rhinoceros": "rinoceronte",
    "rifle": "rifle",
    "river": "río",
    "roller coaster": "montaña rusa",
    "rollerskates": "patines",
    "sailboat": "velero",
    "sandwich": "sándwich",
    "saw": "sierra",
    "saxophone": "saxofón",
    "school bus": "autobús escolar",
    "scissors": "tijeras",
    "scorpion": "escorpión",
    "screwdriver": "destornillador",
    "sea turtle": "tortuga marina",
    "see saw": "balancín",
    "shark": "tiburón",
    "sheep": "oveja",
    "shoe": "zapato",
    "shorts": "pantalones cortos",
    "shovel": "pala",
    "sink": "lavabo",
    "skateboard": "monopatín",
    "skull": "calavera",
    "skyscraper": "rascacielos",
    "sleeping bag": "saco de dormir",
    "smiley face": "cara sonriente",
    "snail": "caracol",
    "snake": "serpiente",
    "snorkel": "tubo de buceo",
    "snowflake": "copo de nieve",
    "snowman": "muñeco de nieve",
    "soccer ball": "balón de fútbol",
    "sock": "calcetín",
    "speedboat": "lancha motora",
    "spider": "araña",
    "spoon": "cuchara",
    "spreadsheet": "hoja de cálculo",
    "square": "cuadrado",
    "squiggle": "garabato",
    "squirrel": "ardilla",
    "stairs": "escaleras",
    "star": "estrella",
    "steak": "filete",
    "stereo": "equipo de música",
    "stethoscope": "estetoscopio",
    "stitches": "puntos de sutura",
    "stop sign": "señal de stop",
    "stove": "cocina",
    "strawberry": "fresa",
    "streetlight": "farola",
    "string bean": "judía verde",
    "submarine": "submarino",
    "suitcase": "maleta",
    "sun": "sol",
    "swan": "cisne",
    "sweater": "jersey",
    "swing set": "columpio",
    "sword": "espada",
    "syringe": "jeringuilla",
    "t-shirt": "camiseta",
    "table": "mesa",
    "teapot": "tetera",
    "teddy-bear": "oso de peluche",
    "telephone": "teléfono",
    "television": "televisión",
    "tennis racquet": "raqueta de tenis",
    "tent": "tienda de campaña",
    "the eiffel tower": "Torre Eiffel",
    "the great wall of china": "Gran Muralla China",
    "the mona lisa": "Mona Lisa",
    "tiger": "tigre",
    "toaster": "tostadora",
    "toe": "dedo del pie",
    "toilet": "inodoro",
    "tooth": "diente",
    "toothbrush": "cepillo de dientes",
    "toothpaste": "pasta de dientes",
    "tornado": "tornado",
    "tractor": "tractor",
    "traffic light": "semáforo",
    "train": "tren",
    "tree": "árbol",
    "triangle": "triángulo",
    "trombone": "trombón",
    "truck": "camión",
    "trumpet": "trompeta",
    "umbrella": "paraguas",
    "underwear": "ropa interior",
    "van": "furgoneta",
    "vase": "jarrón",
    "violin": "violín",
    "washing machine": "lavadora",
    "watermelon": "sandía",
    "waterslide": "tobogán acuático",
    "whale": "ballena",
    "wheel": "rueda",
    "windmill": "molino de viento",
    "wine bottle": "botella de vino",
    "wine glass": "copa de vino",
    "wristwatch": "reloj de pulsera",
    "yoga": "yoga",
    "zebra": "cebra",
    "zigzag": "zigzag"
};

function translateGuess(label) {
    const original = String(label ?? '');

    const key = original
        .toLowerCase()
        .trim()
        .replace(/_/g, ' ');

    return Object.prototype.hasOwnProperty.call(
        GUESS_ES,
        key
    ) ? GUESS_ES[key] : original;
}

function appendGuess(id, label) {
    const log = $(id);

    // No repetir la misma palabra constantemente.

    if (
        log.firstElementChild?.textContent === label
    ) return;

    log.prepend(el('span', '', label));

    while (log.children.length > 12) {
        log.lastChild.remove();
    }
}

function displayGuess(m, restore = false) {

    const label = translateGuess(m.label);

    $('guessText').textContent = m.hit
        ? `¡Lo tengo! ¡${label}!`
        : `¿Será ${label}?`;

    $('confidence').textContent =
        `Confianza: ${Math.round(m.confidence * 100)} %`;

    appendGuess('guessLog', label);

    if (m.hit) {
        $('bot').classList.add('happy');

        if (!restore) celebrate();
    }
}

// ==================================================
// CRONOMETRO
// ==================================================

function updateClock() {
    if (S.screen !== 'draw' || !S.state) return;

    const m = S.state;

    const now = serverTime();

    const remaining = Math.max(
        0,
        m.deadline - now
    );

    const count = Math.ceil(
        (m.start - now) / 1000
    );

    $('clock').textContent =
        Math.ceil(
            Math.min(remaining, m.seconds * 1000) / 1000
        );

    $('timeBar').style.width =
        `${Math.min(100, remaining / m.seconds / 10)}%`;

    $('clock').parentElement.classList.toggle(
        'danger',
        remaining <= 5000 && !m.done
    );

    const overlay = $('canvasOverlay');

    overlay.hidden = !(
        count > 0 ||
        m.done ||
        remaining === 0 ||
        S.socket?.readyState !== WebSocket.OPEN
    );

    if (!overlay.hidden) {

        $('overlayTitle').textContent = m.done
            ? `¡+${m.earned} puntos!`
            : count > 0
                ? `${count}`
                : remaining === 0
                    ? '¡Tiempo!'
                    : 'Reconectando…';

        $('overlayText').textContent = m.done
            ? 'Esperando al resto de artistas…'
            : count > 0
                ? 'Prepárate para dibujar'
                : remaining === 0
                    ? 'Preparando repeticiones…'
                    : 'No cierres esta página.';
    }
}

// ==================================================
// REPETICIONES
// ==================================================


function arcadePop(element) {

    if (
        !element ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
    ) return;

    element.animate([
        {transform: 'scale(.85)', opacity: .6},
        {transform: 'scale(1.08)', opacity: 1},
        {transform: 'scale(1)', opacity: 1}
    ], {
        duration: 260,
        easing: 'ease-out'
    });
}

function arcadeFlash(element) {

    if (
        !element ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
    ) return;

    element.animate([
        {filter: 'brightness(1.5)', transform: 'scale(.97)'},
        {filter: 'brightness(1)', transform: 'scale(1)'}
    ], {
        duration: 250
    });
}

function drawReplay() {
    if (S.screen !== 'replay' || !S.state) return;

    const m = S.state;

    const elapsed = Math.max(
        0,
        serverTime() - m.replayStart
    );

    const clips = m.clips || [];

    if (!clips.length) return;

    let i = clips.findIndex(
        c => elapsed < c.offset + c.duration
    );

    if (i < 0) i = clips.length - 1;

    const c = clips[i];

    const local = Math.max(
        0,
        elapsed - c.offset
    );

    
const target = local * 8;


    if (S.clipKey !== c.id) {
        S.clipKey = c.id;
    arcadePop($('clipName'));
    arcadeFlash(replay);
    beep(640, .07);
        S.clipEvents = 0;

        blank(rc);

        $('clipName').textContent =
            `${c.avatar} ${c.name}`;

        $('clipWord').textContent = c.word;

        $('clipCount').textContent =
            `${i + 1} / ${clips.length}`;

        $('clipPoints').textContent = c.points
            ? `+${c.points} puntos`
            : 'Sin acierto';

        $('replayGuess').textContent = 'Mmm…';

        $('replayLog').replaceChildren();
    }

    while (
        S.clipEvents < c.events.length &&
        c.events[S.clipEvents].t <= target
    ) {

        const e = c.events[S.clipEvents++];

        if (e.kind === 'guess') {

            const label = translateGuess(e.label);

            $('replayGuess').textContent = e.hit
                ? `¡${label}! ¡Acertado!`
                : `¿${label}?`;

            appendGuess('replayLog', label);
    arcadePop($('replayGuess'));
    if (e.hit) {
        celebrate();
        arcadePop($('clipPoints'));
        arcadeFlash(replay);
    }

        } else {

            paint(rc, e);

        }
    }

    $('replayBar').style.width =
        `${Math.min(100, local / c.duration * 100)}%`;
}

// ==================================================
// CLASIFICACION
// ==================================================

function renderScores(m) {
    const final = m.phase === 'FINAL';

    $('scoreRound').textContent = final
        ? 'PODIO FINAL'
        : `CLASIFICACIÓN · RONDA ${m.round}/${m.totalRounds}`;

    const winners = m.players.filter(
        p => p.points === m.players[0]?.points
    );

    $('scoreTitle').textContent = final
        ? (
            winners.length > 1
                ? '¡Empate en el podio!'
                : `${m.players[0]?.avatar || '🏆'} ¡${m.players[0]?.name || 'Fin'} gana!`
        )
        : '¡Menuda ronda!';

    $('scoreSubtitle').textContent = final
        ? 'Gracias por jugar. ¡Hasta la próxima!'
        : 'Cuando todos pulsen continuar, avanzará la partida.';

    const out = $('ranking');

    out.replaceChildren();

    let rank = 0;
    let last = null;

    m.players.forEach((p, i) => {

        if (last !== p.points) rank = i + 1;

        last = p.points;

        const r = el('div', 'rank-item');

        const round = m.roundScores?.find(
            x => x.id === p.id
        );

        const who = el('div');

        who.append(

            el(
                'strong',
                '',
                p.name + (
                    p.id === S.identity.id ? ' (tú)' : ''
                )
            ),

            el(
                'span',
                'sub',
                round
                    ? `+${round.points} esta ronda${
                        round.hit !== null
                            ? ' · ' + (round.hit / 1000).toFixed(1) + ' s'
                            : ''
                    }`
                    : ''
            )
        );

        r.append(
            el(
                'span',
                'rank-number',
                rank === 1 ? '👑' : `${rank}.`
            ),

            el('span', 'rank-avatar', p.avatar),

            who,

            el(
                'strong',
                'rank-points',
                `${p.points} pts`
            )
        );

        out.append(r);
    });

    $('continue').hidden = final;
    $('back').hidden = !final;

    const me = m.players.find(
        p => p.id === S.identity.id
    );

    $('continue').disabled = !!me?.ready;

    $('continue').textContent = me?.ready
        ? 'Esperando…'
        : 'Continuar →';

    $('readyCount').textContent = final
        ? ''
        : `${m.players.filter(p => p.ready).length}/${m.players.length} listos`;
}

// ==================================================
// SONIDOS
// ==================================================

function beep(freq = 720, duration = .16) {

    if (
        S.muted ||
        !audio ||
        audio.state !== 'running'
    ) return;

    try {

        const osc = audio.createOscillator();
        const gain = audio.createGain();

        osc.type = 'sine';

        osc.frequency.value = freq;

        gain.gain.setValueAtTime(
            .08,
            audio.currentTime
        );

        gain.gain.exponentialRampToValueAtTime(
            .001,
            audio.currentTime + duration
        );

        osc.connect(gain);

        gain.connect(audio.destination);

        osc.start();

        osc.stop(audio.currentTime + duration);

    } catch {}
}

function unlockAudio() {

    try {

        audio = audio || new (
            window.AudioContext ||
            window.webkitAudioContext
        )();

        audio.resume();

    } catch {}
}

// ==================================================
// CONFETI
// ==================================================

function celebrate() {

    beep(880, .3);

    if (
        matchMedia('(prefers-reduced-motion: reduce)').matches
    ) return;

    for (let i = 0; i < 35; i++) {

        const c = el('div', 'confetti');

        c.style.left =
            `${Math.random() * 100}%`;

        c.style.background = [
            '#ffda53',
            '#a995ff',
            '#ff829c',
            '#a5e8b3'
        ][i % 4];

        c.style.setProperty(
            '--drift',
            `${(Math.random() - .5) * 180}px`
        );

        c.style.animationDelay =
            `${Math.random() * .4}s`;

        document.body.append(c);

        setTimeout(() => c.remove(), 2400);
    }
}

// ==================================================
// BOTON DE SONIDO
// ==================================================

$('sound').onclick = () => {

    unlockAudio();

    S.muted = !S.muted;

    $('sound').textContent =
        S.muted ? '🔇' : '🔊';

    beep();
};

// ==================================================
// AVATARES
// ==================================================

avatars.forEach(a => {

    const b = el(
        'button',
        a === S.avatar ? 'active' : '',
        a
    );

    b.type = 'button';

    b.setAttribute('aria-label', `Avatar ${a}`);

    b.onclick = () => {

        S.avatar = a;

        document.querySelectorAll(
            '#avatars button'
        ).forEach(x => {

            x.classList.toggle(
                'active',
                x === b
            );

        });
    };

    $('avatars').append(b);
});

// ==================================================
// INICIO DE SESION
// ==================================================

$('login').onsubmit = e => {

    e.preventDefault();

    unlockAudio();

    const name = $('nickname').value.trim();

    if (!name) return;

    if (!send('hello', {
        name,
        avatar: S.avatar
    })) {

        toast('Espera a que se conecte el servidor.');

    }
};

// ==================================================
// CREAR PARTIDA
// ==================================================

$('create').onsubmit = e => {

    e.preventDefault();

    unlockAudio();

    const f = Object.fromEntries(
        new FormData(e.target)
    );

    send('create', {
        name: f.name,
        difficulty: f.difficulty,
        seconds: Number(f.seconds),
        rounds: Number(f.rounds),
        maxPlayers: Number(f.maxPlayers),
        public: f.visibility === 'public'
    });
};

// ==================================================
// UNIRSE A UNA PARTIDA
// ==================================================

$('join').onsubmit = e => {

    e.preventDefault();

    unlockAudio();

    send('join', {
        code: new FormData(e.target)
            .get('code')
            .trim()
            .toUpperCase()
    });
};

// ==================================================
// BOTONES GENERALES
// ==================================================

$('refresh').onclick = () => send('list');

$('history').onclick = () => send('history');

$('copyCode').onclick = async () => {

    try {

        await navigator.clipboard.writeText(S.state.code);

        toast('Código copiado.');

    } catch {

        toast(`Código: ${S.state.code}`);

    }
};

$('ready').onclick = () => {

    const p = S.state?.players.find(
        p => p.id === S.identity.id
    );

    send('ready', {
        ready: !p?.ready
    });
};

$('start').onclick = () => send('start');

$('continue').onclick = () => send('continue');

$('back').onclick = () => send('leave');

$('exit').onclick = () => {

    if (confirm('¿Salir de esta partida?')) {
        send('leave');
    }
};

// ==================================================
// INICIALIZACION
// ==================================================

blank(ctx);

blank(rc);

connect();

// Sincronizar la hora con el servidor.

setInterval(() => {

    if (S.identity) {
        send('ping', {
            sent: Date.now()
        });
    }

}, 5000);

// Enviar los dibujos al servidor.

setInterval(flush, 90);

// Analizar el dibujo con CLIP.

setInterval(classify, 500);

// Actualizar el cronometro y las repeticiones.

setInterval(() => {

    updateClock();

    drawReplay();

}, 16);
