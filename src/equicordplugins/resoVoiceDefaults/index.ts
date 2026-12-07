/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import definePlugin from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { FluxDispatcher } from "@webpack/common";

interface AudioActionCreators {
    setActiveInputProfile(profile: "VOICE_ISOLATION" | "STUDIO" | "CUSTOM"): void;
    setMode(mode: "VOICE_ACTIVITY" | "PUSH_TO_TALK", options: { threshold: number; autoThreshold: boolean; }): void;
    setNoiseCancellation(enabled: boolean, location: string): void;
    setEchoCancellation(enabled: boolean, location: string): void;
    setAutomaticGainControl(enabled: boolean, location: string): void;
    setBypassSystemInputProcessing(enabled: boolean, location: string): void;
    setSilenceWarning(enabled: boolean): void;
    setAttenuation(strength: number, whenISpeak: boolean, whenOthersSpeak: boolean): void;
    setQoS(enabled: boolean): void;
}

const AudioActions: AudioActionCreators = findByPropsLazy("setActiveInputProfile", "setBypassSystemInputProcessing");
const APPLIED_KEY = "ResoVoiceDefaults_applied";
const LOCATION = "ResoVoiceDefaults";

export default definePlugin({
    name: "ResoVoiceDefaults",
    description: "Applies the Resocord voice settings the first time Discord opens.",
    authors: [{ name: "Reso", id: 0n }],
    required: true,
    hidden: true,

    flux: {
        async CONNECTION_OPEN() {
            if (await DataStore.get(APPLIED_KEY)) return;

            AudioActions.setActiveInputProfile("CUSTOM");
            AudioActions.setMode("VOICE_ACTIVITY", { threshold: -99, autoThreshold: false });
            AudioActions.setNoiseCancellation(false, LOCATION);
            AudioActions.setEchoCancellation(false, LOCATION);
            AudioActions.setAutomaticGainControl(false, LOCATION);
            AudioActions.setBypassSystemInputProcessing(false, LOCATION);
            AudioActions.setSilenceWarning(false);
            AudioActions.setAttenuation(0, false, false);
            AudioActions.setQoS(true);
            FluxDispatcher.dispatch({ type: "CONNECTED_DEVICE_NEVER_SHOW_MODAL", neverShowModal: true });
            FluxDispatcher.dispatch({ type: "UNSYNCED_USER_SETTINGS_UPDATE", settings: { disableVoiceChannelChangeAlert: true } });

            await DataStore.set(APPLIED_KEY, true);
        }
    }
});
