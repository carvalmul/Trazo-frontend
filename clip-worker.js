import {
    env,
    AutoTokenizer,
    AutoProcessor,
    CLIPTextModelWithProjection,
    CLIPVisionModelWithProjection,
    RawImage
} from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

env.allowLocalModels = false;
env.useBrowserCache = true;

const MODEL = 'Xenova/clip-vit-base-patch32';

let processor;
let vision;
let labels = [];
let embeddings = [];
let device = 'wasm';

function status(message) {
    self.postMessage({
        type: 'status',
        message
    });
}

function progress(p) {
    if (p.status === 'progress') {
        status(
            'Descargando IA: ' +
            Math.round(p.progress) + '%'
        );
    }
}

function normalize(vector) {
    let norm = 0;

    for (const v of vector) {
        norm += v * v;
    }

    norm = Math.sqrt(norm) || 1;

    return Float32Array.from(
        vector,
        v => v / norm
    );
}

async function initialize() {

    status('Preparando CLIP...');

    const response = await fetch('./words.json');

    if (!response.ok) {
        throw new Error('No se pudo cargar words.json');
    }

    const words = await response.json();

    labels = Object.keys({
        ...words.easy,
        ...words.medium,
        ...words.hard
    });

    labels.push(
        'random scribble',
        'unrecognizable drawing'
    );

    const tokenizer =
        await AutoTokenizer.from_pretrained(MODEL);

    processor =
        await AutoProcessor.from_pretrained(MODEL);

    status('Preparando las palabras...');

    const textModel =
        await CLIPTextModelWithProjection.from_pretrained(
            MODEL,
            {
                device: 'wasm',
                dtype: 'q8',
                progress_callback: progress
            }
        );

    try {

        // Calcular las palabras una sola vez.
        // Procesar en grupos para ahorrar memoria.

        for (let i = 0; i < labels.length; i += 16) {

            const batch = labels.slice(i, i + 16);

            const prompts = batch.map(label =>
                'A simple black and white hand-drawn sketch of a ' +
                label + '.'
            );

            const inputs = tokenizer(prompts, {
                padding: true,
                truncation: true
            });

            const output = await textModel(inputs);

            const tensor = output.text_embeds;
            const size = tensor.dims[1];

            for (let j = 0; j < batch.length; j++) {

                embeddings.push(
                    normalize(
                        tensor.data.slice(
                            j * size,
                            (j + 1) * size
                        )
                    )
                );
            }

            tensor.dispose();

            Object.values(inputs).forEach(
                t => t.dispose?.()
            );
        }

    } finally {
        await textModel.dispose();
    }

    // Intentar utilizar la tarjeta grafica.

    try {

        const adapter =
            await navigator.gpu?.requestAdapter();

        if (!adapter) {
            throw new Error('WebGPU no disponible');
        }

        status('Activando aceleración gráfica...');

        vision =
            await CLIPVisionModelWithProjection
                .from_pretrained(MODEL, {
                    device: 'webgpu',
                    dtype: 'fp16',
                    progress_callback: progress
                });

        device = 'webgpu';

        await warmup();

    } catch (error) {

        console.warn(
            'WebGPU no disponible. Usando CPU.',
            error
        );

        if (vision) {
            await vision.dispose();
        }

        status('Preparando IA mediante CPU...');

        vision =
            await CLIPVisionModelWithProjection
                .from_pretrained(MODEL, {
                    device: 'wasm',
                    dtype: 'q8',
                    progress_callback: progress
                });

        device = 'wasm';

        await warmup();
    }

    self.postMessage({
        type: 'ready',
        device,
        categories: labels.length
    });
}

async function imageEmbedding(image) {

    const inputs = await processor(image);
    const output = await vision(inputs);

    const result = normalize(
        output.image_embeds.data
    );

    output.image_embeds.dispose();

    Object.values(inputs).forEach(
        t => t.dispose?.()
    );

    return result;
}

async function warmup() {

    const pixels = new Uint8ClampedArray(
        224 * 224 * 3
    ).fill(255);

    await imageEmbedding(
        new RawImage(pixels, 224, 224, 3)
    );
}

async function predict(message) {

    const start = performance.now();

    const image = new RawImage(
        new Uint8ClampedArray(message.pixels),
        message.width,
        message.height,
        4
    );

    const vector = await imageEmbedding(image);

    // Comparar el dibujo con todas las palabras.

    const logits = embeddings.map(text => {

        let similarity = 0;

        for (let i = 0; i < vector.length; i++) {
            similarity += vector[i] * text[i];
        }

        return similarity * 100;
    });

    const max = Math.max(...logits);

    const scores = logits.map(
        v => Math.exp(v - max)
    );

    const total = scores.reduce(
        (a, b) => a + b,
        0
    );

    const results = labels.map((label, i) => ({
        label,
        confidence: scores[i] / total
    }));

    results.sort(
        (a, b) => b.confidence - a.confidence
    );

    self.postMessage({
        type: 'result',
        id: message.id,
        results: results.slice(0, 5),
        ms: performance.now() - start
    });
}

self.onmessage = async ({data}) => {

    try {

        if (data.type === 'init') {
            await initialize();
        }

        if (data.type === 'predict') {
            await predict(data);
        }

    } catch (error) {

        self.postMessage({
            type: 'error',
            id: data.id,
            message: error.message
        });
    }
};
