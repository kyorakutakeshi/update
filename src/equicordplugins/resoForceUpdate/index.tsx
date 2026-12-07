/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { Settings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import { Logger } from "@utils/Logger";
import { relaunch } from "@utils/native";
import definePlugin, { PluginNative } from "@utils/types";
import { createRoot } from "@webpack/common";

const STRINGS = {
    title: "تحديث Resocord إلزامي",
    found: "فيه إصدار جديد من Resocord، ولازم يتثبت قبل ما تكمل.",
    checking: "جاري التحقق من آخر إصدار…",
    downloading: "جاري تنزيل التحديث…",
    applying: "جاري تثبيت التحديث…",
    relaunching: "تم التحديث، جاري إعادة تشغيل Discord…",
    failed: "ما قدرنا نكمل التحديث.",
    retry: "حاول مرة ثانية",
    retryIn: (seconds: number) => `بنحاول تلقائياً بعد ${seconds} ثانية.`,
    countdown: (seconds: number) => `فيه تحديث إلزامي لـ Resocord. بيتحدث Discord بعد ${seconds} ثانية.`
};

export const FORCE_UPDATER_ACTIVE = IS_DISCORD_DESKTOP && IS_STANDALONE && !IS_DEV && !IS_UPDATER_DISABLED;

const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const CHECK_RETRY_BASE_MS = 60 * 1000;
const COUNTDOWN_SECONDS = 60;
const RELAUNCH_DELAY_MS = 2000;
const AUTO_RETRY_DELAYS_SECONDS = [5, 15, 45];

type Step = "checking" | "downloading" | "applying" | "relaunching";
type View =
    | { kind: "hidden"; }
    | { kind: "countdown"; seconds: number; }
    | { kind: "busy"; step: Step; }
    | { kind: "failed"; error: string; retryIn: number | null; };

const Native = VencordNative.pluginHelpers.ResoForceUpdate as PluginNative<typeof import("./native")>;
const logger = new Logger("ResoForceUpdate");
const cl = classNameFactory("vc-resoforceupdate-");

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLDivElement | null = null;
let checkTimer: ReturnType<typeof setTimeout> | undefined;
let tickTimer: ReturnType<typeof setInterval> | undefined;
let relaunchTimer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let forcing = false;
let blocking = false;
let firstCheck = true;
let checkFailures = 0;
let failedAttempts = 0;

function swallowKey(e: KeyboardEvent) {
    e.preventDefault();
    e.stopImmediatePropagation();
}

function setBlocking(value: boolean) {
    if (value === blocking) return;
    blocking = value;

    for (const type of ["keydown", "keypress", "keyup"] as const) {
        if (value) window.addEventListener(type, swallowKey, true);
        else window.removeEventListener(type, swallowKey, true);
    }
    if (value && document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

function render(view: View) {
    if (!root) {
        container = document.createElement("div");
        container.id = "vc-resoforceupdate-root";
        document.body.append(container);
        root = createRoot(container);
    }

    setBlocking(view.kind === "busy" || view.kind === "failed");
    root.render(<OverlayView view={view} />);
}

function countdown(seconds: number, onTick: (seconds: number) => void, onDone: () => void) {
    clearInterval(tickTimer);
    onTick(seconds);
    tickTimer = setInterval(() => {
        if (--seconds > 0) return onTick(seconds);
        clearInterval(tickTimer);
        onDone();
    }, 1000);
}

function scheduleCheck(ms: number) {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(runCheck, ms);
}

async function runCheck() {
    const res = await Native.checkLatest();
    if (!running || forcing) return;

    const atStartup = firstCheck;
    firstCheck = false;

    if (!res.ok) {
        logger.warn("Update check failed, retrying in the background.", res.error);
        scheduleCheck(Math.min(CHECK_RETRY_BASE_MS * 2 ** checkFailures++, CHECK_INTERVAL_MS));
        return;
    }

    checkFailures = 0;
    if (!res.outdated) return scheduleCheck(CHECK_INTERVAL_MS);

    forcing = true;
    logger.info(`Release ${res.hash} is newer than this build, forcing the update.`);

    if (atStartup) attempt(res.hash);
    else countdown(COUNTDOWN_SECONDS, seconds => render({ kind: "countdown", seconds }), () => attempt(res.hash));
}

async function attempt(knownHash: string | null) {
    clearInterval(tickTimer);
    let hash = knownHash;

    if (!hash) {
        render({ kind: "busy", step: "checking" });
        const res = await Native.checkLatest();
        if (!running) return;
        if (!res.ok) return fail(res.error);

        if (!res.outdated) {
            forcing = false;
            failedAttempts = 0;
            render({ kind: "hidden" });
            return scheduleCheck(CHECK_INTERVAL_MS);
        }
        hash = res.hash;
    }

    render({ kind: "busy", step: "downloading" });
    const download = await Native.downloadUpdate(hash);
    if (!running) return;
    if (!download.ok) return fail(download.error);

    render({ kind: "busy", step: "applying" });
    const apply = await Native.applyUpdate(hash);
    if (!running) return;
    if (!apply.ok) return fail(apply.error);

    render({ kind: "busy", step: "relaunching" });
    relaunchTimer = setTimeout(relaunch, RELAUNCH_DELAY_MS);
}

function fail(error: string) {
    logger.error("Forced update failed.", error);

    const delay = AUTO_RETRY_DELAYS_SECONDS[failedAttempts++];
    if (delay === undefined) return render({ kind: "failed", error, retryIn: null });

    countdown(delay, retryIn => render({ kind: "failed", error, retryIn }), () => attempt(null));
}

function retryNow() {
    failedAttempts = 0;
    attempt(null);
}

interface OverlayProps {
    view: View;
}

function Overlay({ view }: OverlayProps) {
    if (view.kind === "hidden") return null;

    if (view.kind === "countdown") {
        return (
            <div className={cl("banner")} dir="rtl" role="status">
                {STRINGS.countdown(view.seconds)}
            </div>
        );
    }

    return (
        <div className={cl("overlay")} role="alertdialog" aria-modal="true" aria-labelledby="vc-resoforceupdate-title">
            <div className={cl("card")} dir="rtl">
                <h1 id="vc-resoforceupdate-title" className={cl("title")}>{STRINGS.title}</h1>
                <p className={cl("subtitle")}>{STRINGS.found}</p>

                {view.kind === "busy" ? (
                    <div className={cl("status")}>
                        <div className={cl("spinner")} />
                        <span>{STRINGS[view.step]}</span>
                    </div>
                ) : (
                    <>
                        <p className={cl("error-title")}>{STRINGS.failed}</p>
                        <code className={cl("error")} dir="ltr">{view.error}</code>
                        {view.retryIn !== null ? <p className={cl("hint")}>{STRINGS.retryIn(view.retryIn)}</p> : null}
                        <Button onClick={retryNow}>{STRINGS.retry}</Button>
                    </>
                )}
            </div>
        </div>
    );
}

const OverlayView = ErrorBoundary.wrap(Overlay, { noop: true });

export default definePlugin({
    name: "ResoForceUpdate",
    description: "Keeps Resocord on the latest release by forcing updates.",
    authors: [{ name: "Reso", id: 0n }],
    required: true,
    hidden: true,

    start() {
        if (!FORCE_UPDATER_ACTIVE) return;

        running = true;
        Settings.autoUpdate = true;
        runCheck();
    },

    stop() {
        running = false;
        forcing = false;
        firstCheck = true;
        checkFailures = 0;
        failedAttempts = 0;
        clearTimeout(checkTimer);
        clearInterval(tickTimer);
        clearTimeout(relaunchTimer);
        setBlocking(false);
        root?.unmount();
        container?.remove();
        root = null;
        container = null;
    }
});
