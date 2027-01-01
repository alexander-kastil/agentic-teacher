// What the integration suites share: the activated extension, waiting for what happens, stand-ins for the dialogs and the
// server, and ZIP files.
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import * as zlib from "node:zlib";
import type { AddressInfo } from "node:net";
import * as vscode from "vscode";
import type { TeacherApi } from "../../src/extension";

export async function activate(): Promise<TeacherApi> {
  const ext = vscode.extensions.getExtension<TeacherApi>("integrations-at.class-teacher");
  assert.ok(ext, "extension is installed in the test host");
  const api = await ext.activate();
  assert.equal(ext.isActive, true);
  return api;
}

export const root = (): string => vscode.workspace.workspaceFolders![0].uri.fsPath;

/**
 * Resolves when the condition holds: looked at again on every `event`, or, where VS Code has none, as often as the event
 * loop gets to it. The deadline only ends a run that would never get there.
 */
export function until(condition: () => boolean, what: string | (() => string), event?: vscode.Event<unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    let listener: vscode.Disposable | undefined;
    let next: NodeJS.Timeout | undefined;
    const end = (error?: Error) => {
      listener?.dispose();
      clearTimeout(next);
      clearTimeout(deadline);
      if (error) reject(error);
      else resolve();
    };
    const deadline = setTimeout(() => end(new Error(`Never happened: ${typeof what === "string" ? what : what()}`)), 20_000);
    const look = () => {
      try {
        if (condition()) return end();
      } catch (err) {
        return end(err as Error);
      }
      if (!event) next = setTimeout(look, 20);
    };
    listener = event?.(look);
    look();
  });
}

/**
 * VS Code starts to watch a folder some time after it is asked to, and says nothing when it does; what is written before
 * is never reported. This writes a file into the teacher's folder again and again until a watcher reports it.
 */
export async function watching(): Promise<void> {
  const folder = path.join(root(), ".work", "agentic-teacher");
  const probe = path.join(folder, "log", "watch-probe.tmp");
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(folder), "**/*"));
  let reported = false;
  watcher.onDidCreate(() => (reported = true));
  watcher.onDidChange(() => (reported = true));
  let written = 0;
  await until(() => {
    if (!reported && Date.now() - written > 500) fs.writeFileSync(probe, String((written = Date.now())));
    return reported;
  }, "the teacher's folder is watched");
  watcher.dispose();
  fs.rmSync(probe, { force: true });
}

/** Puts stand-ins on an object, such as the dialogs of vscode.window; the result puts the originals back. */
export function replace<T extends object>(target: T, stand: Record<string, unknown>): () => void {
  const original = Object.fromEntries(Object.keys(stand).map((key) => [key, (target as Record<string, unknown>)[key]]));
  Object.assign(target, stand);
  return () => void Object.assign(target, original);
}

/** The answer of a stand-in for fetch. */
export const answer = (status: number, body?: unknown): Response => new Response(body === undefined ? null : JSON.stringify(body), { status });

export const sendJson = (res: http.ServerResponse, body: unknown): void => void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));

export async function listen(handler: http.RequestListener): Promise<{ server: http.Server; base: string }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

export const signOut = () => vscode.commands.executeCommand("agenticTeacher.signOut");

export const signIn = (server: string) => vscode.commands.executeCommand("agenticTeacher.signIn", server);

export const forgetServerUrl = () => vscode.workspace.getConfiguration("agenticTeacher").update("serverUrl", undefined, vscode.ConfigurationTarget.Global);

export function buildZip(entries: Array<{ name: string; data: string }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = Buffer.from(entry.data, "utf8");
    const comp = zlib.deflateRawSync(raw);
    const crc = zlib.crc32(raw) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, comp);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);
    offset += local.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}
