import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { pingDb } from './db.js';
import { notesRouter } from './services/notes.js';
import { authRouter } from './services/auth.js';
import { sysRouter } from './services/sys.js';
import { menuRouter } from './services/menu.js';
import { camerasRouter } from './services/cameras.js';
import { todosRouter } from './services/todos.js';
import { attachRobot, robotRouter, shutdownRobot } from './services/robot.js';
import { attachRobotCamera } from './services/robotCamera.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDist = path.resolve(__dirname, '../../frontend/build');
const indexHtml = path.join(frontendDist, 'index.html');

const app = express();
const port = Number(process.env.PORT) || 3001;
const host = process.env.HOST || '127.0.0.1';

app.use(express.json({ limit: '20mb' }));

app.get('/api/health', (_req, res) => {
	pingDb();
	res.json({ ok: true, service: 'grksite-api', db: 'sqlite' });
});

app.use('/api/auth', authRouter);
app.use('/api/notes', notesRouter);
app.use('/api/sys', sysRouter);
app.use('/api/menu', menuRouter);
app.use('/api/cameras', camerasRouter);
app.use('/api/todos', todosRouter);
app.use('/api/robot', robotRouter);

app.use('/api', (_req, res) => {
	res.status(404).json({ error: 'not found' });
});

app.use(express.static(frontendDist));

app.use((req, res, next) => {
	if (req.method !== 'GET' && req.method !== 'HEAD') {
		next();
		return;
	}

	if (!fs.existsSync(indexHtml)) {
		res.status(404).send('Frontend build not found. Run npm run build.');
		return;
	}

	res.sendFile(indexHtml, (err) => {
		if (err) next(err);
	});
});

const server = createServer(app);
const io = new Server(server, {
	pingInterval: 1000,
	// A camera stall of a couple of seconds used to miss this and drop the drive
	// socket. The server then turns the relay off.
	pingTimeout: 10000,
	// Camera frames are already JPEG. Deflate spends Pi 3 CPU and does not shrink them.
	perMessageDeflate: false,
	maxHttpBufferSize: 2_000_000
});
attachRobot(io);
attachRobotCamera(io);

server.listen(port, host, () => {
	const frontend = fs.existsSync(indexHtml) ? 'serving frontend' : 'API only (run npm run build)';
	console.log(`API listening on http://${host}:${port} (${frontend})`);
});

function stop() {
	if (stop.started) return;
	stop.started = true;
	shutdownRobot()
		.catch((err) => console.error(err))
		.finally(() => {
			server.close(() => process.exit(0));
			setTimeout(() => process.exit(0), 4000).unref();
		});
}

process.once('SIGTERM', stop);
process.once('SIGINT', stop);
