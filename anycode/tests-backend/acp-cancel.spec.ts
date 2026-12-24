import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

const MOCK_ACP_AGENT_PY = `
import json
import sys
import threading
import time

mode = sys.argv[1]
log_path = sys.argv[2]
heartbeat_path = sys.argv[3]

write_lock = threading.Lock()
cancel_event = threading.Event()
current_session_id = "e2e-session-1"

def log_event(event):
    with open(log_path, "a", encoding="utf-8") as f:
        f.write(json.dumps(event) + "\\n")
        f.flush()

def send(msg):
    with write_lock:
        sys.stdout.write(json.dumps(msg) + "\\n")
        sys.stdout.flush()

def handle_prompt(req_id, params):
    cancel_event.clear()
    blocks = params.get("prompt", [])
    text = blocks[0].get("text", "") if blocks else ""
    log_event({"event": "prompt_start", "text": text})

    if text == "quick":
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": current_session_id,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {"type": "text", "text": "quick-ok"}
                }
            }
        })
        send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})
        return

    send({
        "jsonrpc": "2.0",
        "method": "session/update",
        "params": {
            "sessionId": current_session_id,
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": "Working on multi-step task..."}
            }
        }
    })

    if mode == "cooperative":
        while not cancel_event.is_set():
            with open(heartbeat_path, "a", encoding="utf-8") as hf:
                hf.write("tick\\n")
                hf.flush()
            time.sleep(0.05)
        # Brief delay so UI clearly observes backend-confirmed stop before ack.
        time.sleep(0.15)
        log_event({"event": "prompt_cancelled"})
        send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "cancelled"}})
    elif mode == "unresponsive":
        while True:
            with open(heartbeat_path, "a", encoding="utf-8") as hf:
                hf.write("tick\\n")
                hf.flush()
            time.sleep(0.05)

for raw_line in sys.stdin:
    line = raw_line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    req_id = msg.get("id")

    if method == "initialize":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": 1,
                "agentCapabilities": {},
                "authMethods": []
            }
        })
    elif method == "session/new":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {"sessionId": current_session_id}
        })
    elif method == "session/prompt":
        threading.Thread(target=handle_prompt, args=(req_id, msg.get("params") or {}), daemon=True).start()
    elif method in ("session/cancel", "$/cancel_request"):
        log_event({"event": "cancel_received", "method": method})
        cancel_event.set()
`;

function resolveBackendBinary(): string {
    if (process.env.ANYCODE_BIN && fs.existsSync(process.env.ANYCODE_BIN)) {
        return process.env.ANYCODE_BIN;
    }
    const ext = process.platform === 'win32' ? '.exe' : '';
    const candidates = [
        path.join(REPO_ROOT, 'anycode-backend/target/debug', `anycode${ext}`),
        path.join(REPO_ROOT, 'anycode-backend/target/release', `anycode${ext}`),
    ];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }
    throw new Error(
        `Anycode backend binary not found. Run "pnpm test:e2e:backend" from repo root or build anycode-backend first. Checked: ${candidates.join(', ')}`,
    );
}

async function getFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            server.close(() => resolve(port));
        });
    });
}

async function waitForHttpReady(url: string, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(url);
            if (res.ok) return;
        } catch {
            // Keep polling until server binds.
        }
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Backend did not become ready at ${url} within ${timeoutMs}ms`);
}

function countLines(filePath: string): number {
    if (!fs.existsSync(filePath)) return 0;
    const content = fs.readFileSync(filePath, 'utf-8');
    return content ? content.trimEnd().split('\n').length : 0;
}

async function startBackend(projectDir: string, homeDir: string): Promise<{ proc: ChildProcess; baseUrl: string }> {
    const bin = resolveBackendBinary();
    const port = await getFreePort();
    const proc = spawn(bin, ['--port', String(port)], {
        cwd: projectDir,
        env: {
            ...process.env,
            HOME: homeDir,
            XDG_DATA_HOME: path.join(homeDir, '.local', 'share'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });

    const logs: string[] = [];
    proc.stdout?.on('data', (chunk) => logs.push(chunk.toString()));
    proc.stderr?.on('data', (chunk) => logs.push(chunk.toString()));

    const baseUrl = `http://127.0.0.1:${port}`;
    try {
        await waitForHttpReady(baseUrl);
    } catch (err) {
        proc.kill('SIGKILL');
        throw new Error(`${String(err)}\nBackend logs:\n${logs.join('')}`);
    }

    return { proc, baseUrl };
}

async function stopBackend(proc: ChildProcess): Promise<void> {
    if (proc.exitCode !== null) return;
    proc.kill('SIGTERM');
    await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
            proc.kill('SIGKILL');
            resolve();
        }, 3000);
        proc.once('exit', () => {
            clearTimeout(timer);
            resolve();
        });
    });
}

async function seedAndStartAgent(page: Page, baseUrl: string, agent: { id: string; name: string; command: string; args: string[] }) {
    await page.addInitScript((agentsList) => {
        if (!window.localStorage.getItem('acpAgents')) {
            window.localStorage.setItem('acpAgents', JSON.stringify(agentsList));
        }
    }, [agent]);

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    const startBtn = page.getByTitle(`Start ${agent.name} in`).first();
    await expect(startBtn).toBeVisible({ timeout: 15_000 });
    await startBtn.click();

    const textarea = page.locator('.acp-input textarea').first();
    await expect(textarea).toBeVisible({ timeout: 15_000 });
    await expect(textarea).toBeEnabled({ timeout: 15_000 });
    // Wait until acp:start completes (starting spinner disappears) before submitting a prompt.
    await expect(page.locator('.acp-input-spinner')).toBeHidden({ timeout: 15_000 });
    return textarea;
}

test.describe('Full-stack ACP Stop/Cancel E2E (browser + real Rust backend)', () => {
    let tmpDir: string;
    let projectDir: string;
    let homeDir: string;
    let mockScript: string;
    let backend: { proc: ChildProcess; baseUrl: string };

    test.beforeEach(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anycode-e2e-cancel-'));
        projectDir = path.join(tmpDir, 'project');
        homeDir = path.join(tmpDir, 'home');
        fs.mkdirSync(projectDir, { recursive: true });
        fs.mkdirSync(homeDir, { recursive: true });
        fs.writeFileSync(path.join(projectDir, 'README.md'), '# E2E Test Project\n');

        mockScript = path.join(tmpDir, 'mock_acp.py');
        fs.writeFileSync(mockScript, MOCK_ACP_AGENT_PY);

        backend = await startBackend(projectDir, homeDir);
    });

    test.afterEach(async () => {
        if (backend) {
            await stopBackend(backend.proc);
        }
        if (tmpDir) {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('cooperative agent: clicking Stop halts backend turn, survives F5 reload, and accepts next prompt', async ({ page }) => {
        const logPath = path.join(tmpDir, 'coop-events.jsonl');
        const heartbeatPath = path.join(tmpDir, 'coop-heartbeat.txt');

        const textarea = await seedAndStartAgent(page, backend.baseUrl, {
            id: 'mock-coop',
            name: 'Mock Coop Agent',
            command: 'python3',
            args: [mockScript, 'cooperative', logPath, heartbeatPath],
        });

        await textarea.fill('Run a long cooperative task');
        await textarea.press('Enter');

        const stopBtn = page.locator('.acp-stop-prompt-btn');
        await expect(stopBtn).toBeVisible({ timeout: 10_000 });
        await expect.poll(() => countLines(heartbeatPath), { timeout: 5_000 }).toBeGreaterThan(0);

        // Click Stop and wait for backend-confirmed cancellation.
        await stopBtn.click();
        await expect(stopBtn).toBeHidden({ timeout: 10_000 });

        const countRightAfterStop = countLines(heartbeatPath);
        await page.waitForTimeout(350);
        expect(countLines(heartbeatPath)).toBe(countRightAfterStop);

        // Reload page (F5) and confirm reconnected session is truly idle and not running in background.
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('.acp-input textarea').first()).toBeVisible({ timeout: 15_000 });
        await expect(stopBtn).toBeHidden();
        await page.waitForTimeout(350);
        expect(countLines(heartbeatPath)).toBe(countRightAfterStop);

        // Follow-up prompt on the same cooperative session still works cleanly.
        const reloadedTextarea = page.locator('.acp-input textarea').first();
        await reloadedTextarea.fill('quick');
        await reloadedTextarea.press('Enter');
        await expect(page.getByText('quick-ok')).toBeVisible({ timeout: 10_000 });
        await expect(stopBtn).toBeHidden();
    });

    test('unresponsive agent: UI waits for backend force-stop, terminates background work, and stays stopped after F5 reload', async ({ page }) => {
        const logPath = path.join(tmpDir, 'stuck-events.jsonl');
        const heartbeatPath = path.join(tmpDir, 'stuck-heartbeat.txt');

        const textarea = await seedAndStartAgent(page, backend.baseUrl, {
            id: 'mock-stuck',
            name: 'Mock Stuck Agent',
            command: 'python3',
            args: [mockScript, 'unresponsive', logPath, heartbeatPath],
        });

        await textarea.fill('Run an unresponsive background task');
        await textarea.press('Enter');

        const stopBtn = page.locator('.acp-stop-prompt-btn');
        await expect(stopBtn).toBeVisible({ timeout: 10_000 });
        await expect.poll(() => countLines(heartbeatPath), { timeout: 5_000 }).toBeGreaterThan(0);

        // Click Stop: UI must NOT prematurely pretend stopped while backend is still waiting to cancel.
        await stopBtn.click();
        await page.waitForTimeout(300);
        await expect(stopBtn).toBeVisible();

        // After the 4s grace timeout, backend force-terminates the stuck process and confirms stop.
        await expect(stopBtn).toBeHidden({ timeout: 10_000 });
        await expect(
            page.getByText('Agent did not respond to cancel and was stopped'),
        ).toBeVisible({ timeout: 5_000 });

        const countAfterForceStop = countLines(heartbeatPath);

        // Reload page (F5) and confirm the agent stays idle and writes zero further heartbeats.
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('.acp-input textarea').first()).toBeVisible({ timeout: 15_000 });
        await expect(stopBtn).toBeHidden();
        await page.waitForTimeout(500);
        expect(countLines(heartbeatPath)).toBe(countAfterForceStop);
    });
});
