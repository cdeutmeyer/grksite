import { spawn } from 'node:child_process';
import { userFromCookie } from './auth.js';

// OV5647 on the CSI port. The ISP encodes MJPEG, and the page still
// paints those JPEGs. 1296x972 is the full-frame binned mode, scaled to
// 960x720 so the picture stays 4:3. JPEG quality 70 at 10 fps.
// --flush sends each frame as soon as it is encoded.
const CAPTURE = '/usr/bin/rpicam-vid';
const CAPTURE_ARGS = [
	'-t', '0',
	'-n',
	'--codec', 'mjpeg',
	'--width', '960',
	'--height', '720',
	'--framerate', '10',
	'--mode', '1296:972:10:P',
	'--quality', '70',
	'--denoise', 'cdn_off',
	'--flush',
	'-o', '-'
];

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
const MAX_PENDING = 800_000;

const viewers = new Set();
let child = null;
let generation = 0;
let pending = Buffer.alloc(0);
let restartTimer = null;

export function takeJpegs(chunk) {
	pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
	const frames = [];
	while (pending.length >= 2) {
		const start = pending.indexOf(SOI);
		if (start < 0) {
			pending = pending.subarray(pending.length - 1);
			break;
		}
		if (start > 0) pending = pending.subarray(start);
		const end = pending.indexOf(EOI, 2);
		if (end < 0) {
			if (pending.length > MAX_PENDING) pending = Buffer.alloc(0);
			break;
		}
		frames.push(Buffer.from(pending.subarray(0, end + 2)));
		pending = pending.subarray(end + 2);
	}
	return frames;
}

function broadcast(frame) {
	for (const socket of viewers) socket.volatile.emit('frame', frame);
}

function scheduleRestart(gen) {
	if (gen !== generation || viewers.size === 0) return;
	clearTimeout(restartTimer);
	restartTimer = setTimeout(() => {
		restartTimer = null;
		if (gen === generation && viewers.size === 0) return;
		if (gen === generation && !child) startCamera();
	}, 2000);
	restartTimer.unref();
}

function startCamera() {
	if (child || viewers.size === 0) return;
	const gen = generation;
	pending = Buffer.alloc(0);
	let stderr = '';
	const proc = spawn(CAPTURE, CAPTURE_ARGS, { stdio: ['ignore', 'pipe', 'pipe'] });
	child = proc;
	proc.stdout.on('data', (chunk) => {
		if (child !== proc) return;
		for (const frame of takeJpegs(chunk)) broadcast(frame);
	});
	proc.stderr.on('data', (chunk) => {
		stderr = (stderr + chunk.toString('utf8')).slice(-400);
	});
	proc.on('error', (err) => {
		console.error('robot camera failed to start', err);
		if (child === proc) child = null;
		for (const socket of viewers) socket.emit('problem', { error: 'camera unavailable' });
		scheduleRestart(gen);
	});
	proc.on('exit', (code) => {
		if (child === proc) child = null;
		if (gen !== generation || viewers.size === 0) return;
		if (code !== 0 && code != null) {
			console.error('robot camera exited', code, stderr.trim());
			for (const socket of viewers) socket.emit('problem', { error: 'camera unavailable' });
		}
		scheduleRestart(gen);
	});
}

export function stopRobotCamera() {
	generation += 1;
	clearTimeout(restartTimer);
	restartTimer = null;
	pending = Buffer.alloc(0);
	const proc = child;
	child = null;
	if (!proc) return;
	proc.kill('SIGTERM');
	const timer = setTimeout(() => {
		if (proc.exitCode == null && proc.signalCode == null) proc.kill('SIGKILL');
	}, 1000);
	timer.unref();
	proc.once('exit', () => clearTimeout(timer));
}

export function attachRobotCamera(io) {
	const nsp = io.of('/robot-cam');
	nsp.use((socket, next) => {
		const user = userFromCookie(socket.handshake.headers.cookie);
		if (!user) {
			next(new Error('sign in required'));
			return;
		}
		socket.data.user = user;
		next();
	});

	nsp.on('connection', (socket) => {
		viewers.add(socket);
		startCamera();
		socket.on('disconnect', () => {
			viewers.delete(socket);
			if (viewers.size === 0) stopRobotCamera();
		});
	});
}
