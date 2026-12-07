/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ASAR_FILE } from "@main/updater/common";
import { fetchBuffer, fetchJson } from "@main/utils/http";
import { VENCORD_USER_AGENT } from "@shared/vencordUserAgent";
import { createHash } from "crypto";
import { IpcMainInvokeEvent } from "electron";
import { readFileSync, writeFileSync } from "original-fs";

import gitHash from "~git-hash";
import gitRemote from "~git-remote";

interface GitHubRelease {
    name: string | null;
    assets: { name: string; browser_download_url: string; size: number; digest?: string | null; }[];
}

interface Pending {
    hash: string;
    url: string;
    size: number;
    sha256: string | null;
}

export type Result<T = object> = ({ ok: true; } & T) | { ok: false; error: string; };

const API = `https://api.github.com/repos/${gitRemote}`;
const RELEASE_NAME = /^update ([0-9a-f]{40})$/;
const headers = { "User-Agent": VENCORD_USER_AGENT, Accept: "application/vnd.github+json" };

let pending: Pending | null = null;
let downloaded: Buffer | null = null;

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const firstLine = (err: unknown) => (err instanceof Error ? err.message : String(err)).split("\n")[0];

export async function checkLatest(_: IpcMainInvokeEvent): Promise<Result<{ outdated: boolean; hash: string; }>> {
    try {
        const release = await fetchJson<GitHubRelease>(`${API}/releases/latest`, { headers });

        const hash = RELEASE_NAME.exec(release.name ?? "")?.[1];
        if (!hash) return { ok: false, error: `The latest release name "${release.name}" is not "update <hash>".` };
        if (hash === gitHash) return { ok: true, outdated: false, hash };

        const { status } = await fetchJson<{ status: string; }>(`${API}/compare/${gitHash}...${hash}`, { headers });
        if (status !== "ahead") return { ok: true, outdated: false, hash };

        const asset = release.assets.find(a => a.name === ASAR_FILE);
        if (!asset) return { ok: false, error: `Release ${hash} has no ${ASAR_FILE}.` };

        if (pending?.hash !== hash) downloaded = null;
        pending = {
            hash,
            url: asset.browser_download_url,
            size: asset.size,
            sha256: asset.digest?.startsWith("sha256:") ? asset.digest.slice(7) : null
        };

        return { ok: true, outdated: true, hash };
    } catch (err) {
        return { ok: false, error: firstLine(err) };
    }
}

export async function downloadUpdate(_: IpcMainInvokeEvent, hash: unknown): Promise<Result> {
    if (typeof hash !== "string" || pending?.hash !== hash)
        return { ok: false, error: "No checked update matches this request." };

    try {
        const data = await fetchBuffer(pending.url, { headers: { "User-Agent": VENCORD_USER_AGENT } });

        if (data.length !== pending.size)
            return { ok: false, error: `The download is incomplete (${data.length} of ${pending.size} bytes).` };
        if (pending.sha256 && sha256(data) !== pending.sha256)
            return { ok: false, error: "The download failed its checksum." };
        if (data.length < 8 || data.readUInt32LE(0) !== 4)
            return { ok: false, error: "The download is not a valid asar file." };

        downloaded = data;
        return { ok: true };
    } catch (err) {
        return { ok: false, error: firstLine(err) };
    }
}

export function applyUpdate(_: IpcMainInvokeEvent, hash: unknown): Result {
    if (typeof hash !== "string" || pending?.hash !== hash || !downloaded)
        return { ok: false, error: "The update has not been downloaded yet." };

    const data = downloaded;
    const expected = sha256(data);
    let error = "The written file did not match the download.";

    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            writeFileSync(__dirname, data, { flush: true });
            if (sha256(readFileSync(__dirname)) === expected) {
                downloaded = null;
                return { ok: true };
            }
        } catch (err) {
            error = `Could not write the update (${(err as NodeJS.ErrnoException).code ?? "unknown error"}).`;
        }
    }

    return { ok: false, error };
}
