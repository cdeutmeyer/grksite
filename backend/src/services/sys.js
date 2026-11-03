import os from 'node:os';
import { readFile, statfs } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Router } from 'express';

const execFileAsync = promisify(execFile);

async function vcgencmd(...args) {
	try {
		const { stdout } = await execFileAsync('vcgencmd', args, { timeout: 2000 });
		return stdout.trim();
	} catch {
		return null;
	}
}

function parseVolts(text) {
	const match = text?.match(/([0-9.]+)\s*V/i);
	return match ? Number(match[1]) : null;
}

function decodeThrottled(text) {
	const match = text?.match(/0x[0-9a-fA-F]+/);
	if (!match) return null;
	const n = Number.parseInt(match[0], 16);
	return {
		raw: match[0],
		underVoltageNow: Boolean(n & 0x1),
		freqCappedNow: Boolean(n & 0x2),
		throttledNow: Boolean(n & 0x4),
		softTempLimitNow: Boolean(n & 0x8),
		underVoltageOccurred: Boolean(n & 0x10000),
		freqCappedOccurred: Boolean(n & 0x20000),
		throttledOccurred: Boolean(n & 0x40000),
		softTempLimitOccurred: Boolean(n & 0x80000)
	};
}

async function readTempC() {
	try {
		const raw = await readFile('/sys/class/thermal/thermal_zone0/temp', 'utf8');
		return Number(raw.trim()) / 1000;
	} catch {
		return null;
	}
}

async function readMemory() {
	try {
		const text = await readFile('/proc/meminfo', 'utf8');
		const get = (key) => {
			const match = text.match(new RegExp(`^${key}:\\s+(\\d+)`, 'm'));
			return match ? Number(match[1]) * 1024 : null;
		};
		const total = get('MemTotal');
		const available = get('MemAvailable') ?? get('MemFree');
		return {
			total,
			available,
			used: total != null && available != null ? total - available : null
		};
	} catch {
		const total = os.totalmem();
		const available = os.freemem();
		return { total, available, used: total - available };
	}
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readGpioLevel(offset) {
	const { stdout } = await execFileAsync(
		'gpioget',
		['-c', '0', '-a', '--numeric', String(offset)],
		{ timeout: 2000 }
	);
	const level = Number(stdout.trim());
	return level === 0 || level === 1 ? level : null;
}

// nmcli reports 0-100 for the associated network. --rescan no avoids a scan that would stall the link.
async function readWifiSignal() {
	try {
		const { stdout } = await execFileAsync(
			'nmcli',
			['-t', '-f', 'IN-USE,SIGNAL', 'dev', 'wifi', 'list', '--rescan', 'no'],
			{ timeout: 2000 }
		);
		for (const line of stdout.split('\n')) {
			const [used, signal] = line.trim().split(':');
			if (used !== '*') continue;
			const value = Number(signal);
			return Number.isFinite(value) ? value : null;
		}
		return null;
	} catch {
		return null;
	}
}

// PiSugar S Plus has no fuel gauge. With the auto-startup switch on, GPIO3
// (SCL) stays low while a charger is connected and high when on battery.
export async function readCharging() {
	try {
		const first = await readGpioLevel(3);
		if (first == null) return null;
		await sleep(500);
		const second = await readGpioLevel(3);
		if (second == null) return null;
		return first === 0 && second === 0;
	} catch {
		return null;
	}
}

async function readDisk() {
	try {
		const stats = await statfs('/');
		const total = Number(stats.blocks) * Number(stats.bsize);
		const available = Number(stats.bavail) * Number(stats.bsize);
		return {
			total,
			available,
			used: total - available
		};
	} catch {
		return { total: null, available: null, used: null };
	}
}

export const sysRouter = Router();

sysRouter.get('/', async (_req, res) => {
	const [tempC, memory, disk, voltsRaw, sdramRaw, throttledRaw, charging, wifiSignal] = await Promise.all([
		readTempC(),
		readMemory(),
		readDisk(),
		vcgencmd('measure_volts'),
		vcgencmd('measure_volts', 'sdram_c'),
		vcgencmd('get_throttled'),
		readCharging(),
		readWifiSignal()
	]);

	const throttle = decodeThrottled(throttledRaw);
	const powerOk =
		throttle == null ? null : !throttle.underVoltageNow && !throttle.throttledNow;

	res.json({
		hostname: os.hostname(),
		uptimeSec: os.uptime(),
		load: os.loadavg(),
		tempC,
		memory,
		disk,
		volts: {
			core: parseVolts(voltsRaw),
			sdram: parseVolts(sdramRaw)
		},
		throttle,
		powerOk,
		battery: {
			charging
		},
		wifi: {
			signal: wifiSignal
		}
	});
});
