import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { win32 } from 'node:path';
import { writeExclusive } from './exclusiveFile';

export class ElevationCancelled extends Error {}
export class ProductPathError extends Error {}
export class ProductChanged extends Error {}
export class StagingChanged extends Error {}

function encoded(text: string) {
    return Buffer.from(text, 'utf16le').toString('base64');
}

function digest(bytes: Buffer) {
    return createHash('sha256').update(bytes).digest('hex');
}

// Only base64 and hexadecimal constants enter PowerShell source.
function updateScript(target: string, source: string, before: Buffer, after: Buffer) {
    return `
$ErrorActionPreference = 'Stop'
$target = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encoded(target)}'))
$source = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encoded(source)}'))
$sha = [Security.Cryptography.SHA256]::Create()
function Digest([byte[]]$bytes) {
    return [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '')
}
function CheckPath([string]$path) {
    $item = [IO.FileInfo]::new($path)
    if (!$item.Exists -or $item.Length -gt 8MB) { exit 21001 }
    while ($null -ne $item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 21001 }
        if ($item -is [IO.FileInfo]) { $item = $item.Directory } else { $item = $item.Parent }
    }
}
$temp = $target + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
$owned = $false
try {
    CheckPath $source
    CheckPath $target
    $data = [IO.File]::ReadAllBytes($source)
    if ((Digest $data) -ne '${digest(after)}') { exit 21002 }
    $stream = [IO.File]::Open($temp, 'CreateNew', 'Write', 'None')
    $owned = $true
    try { $stream.Write($data, 0, $data.Length) } finally { $stream.Dispose() }
    CheckPath $target
    if ((Digest ([IO.File]::ReadAllBytes($target))) -ne '${digest(before)}') { exit 21003 }
    [IO.File]::Replace($temp, $target, [NullString]::Value)
    $owned = $false
} catch {
    exit ($_.Exception.GetBaseException().HResult -band 0xffff)
} finally {
    if ($owned) { [IO.File]::Delete($temp) }
}
exit 0`;
}

async function launch(script: string) {
    const root = process.env.SystemRoot;
    if (!root || !win32.isAbsolute(root)) throw new Error('Missing Windows system root');
    const shell = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const launcher = `
$ErrorActionPreference = 'Stop'
$info = [Diagnostics.ProcessStartInfo]::new()
$info.FileName = [IO.Path]::Combine($PSHOME, 'powershell.exe')
$info.Arguments = '-NoProfile -NonInteractive -EncodedCommand ${encoded(script)}'
$info.UseShellExecute = $true
$info.Verb = 'runas'
$info.WindowStyle = 'Hidden'
$info.WorkingDirectory = $PSHOME
try {
    $child = [Diagnostics.Process]::Start($info)
    $child.WaitForExit()
    exit $child.ExitCode
} catch {
    $cause = $_.Exception.GetBaseException()
    if ($cause -is [ComponentModel.Win32Exception]) { exit $cause.NativeErrorCode }
    exit 74
}`;
    await new Promise<void>((resolve, reject) => {
        execFile(shell, ['-NoProfile', '-NonInteractive', '-Command', launcher],
            { windowsHide: true, cwd: win32.dirname(shell) }, error => {
                if (!error) return resolve();
                switch (error.code) {
                    case 1223: return reject(new ElevationCancelled());
                    case 21001: return reject(new ProductPathError());
                    case 21002: return reject(new StagingChanged());
                    case 21003: return reject(new ProductChanged());
                }
                // execFile errors include the entire command. Never surface it.
                reject(new Error(`Windows UAC (${error.code ?? error.signal ?? 'unknown'})`));
            });
    });
}

export async function elevateProduct(path: string, storage: string, bytes: Buffer, updated: Buffer) {
    const source = win32.join(storage, randomUUID() + '.tmp');
    if (![source, path].every(p => /^[a-z]:\\[^:]+$/i.test(p) && win32.normalize(p) === p)
        || win32.basename(path) !== 'product.json') throw new ProductPathError();
    await writeExclusive(source, updated, 0o600);
    try {
        await launch(updateScript(path, source, bytes, updated));
    } finally {
        await unlink(source).catch(() => {});
    }
}
