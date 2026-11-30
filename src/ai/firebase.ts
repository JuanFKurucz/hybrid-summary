import { GoogleAIBackend, getAI, getGenerativeModel } from "firebase/ai";
import { initializeApp } from "firebase/app";
import {
  ReCaptchaEnterpriseProvider,
  initializeAppCheck,
} from "firebase/app-check";
import { createReader } from "./reader";

const firebaseSdk = {
  initializeApp,
  setDebugMode: (enabled: boolean) => {
    const debugScope = globalThis as typeof globalThis & {
      FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean;
    };
    debugScope.FIREBASE_APPCHECK_DEBUG_TOKEN = enabled;
  },
  // Classic reCAPTCHA v3 can no longer be registered for new App Check apps; Enterprise (Fraud Defense) is free up to 10,000 checks a month.
  createAppCheckProvider: (siteKey: string) =>
    new ReCaptchaEnterpriseProvider(siteKey),
  initializeAppCheck,
  createBackend: () => new GoogleAIBackend(),
  getAI,
  getGenerativeModel,
};

/** On-device section work plus the cloud-only model for whole chapters. */
export function createFirebaseReader(env: Readonly<Record<string, unknown>>) {
  return createReader(env, firebaseSdk);
}
