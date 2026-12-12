import { NativeModules, PermissionsAndroid, Platform } from "react-native";

const { BANKS, uniqueEvents } = require("./domain.cjs");
const native = Platform.OS === "android" ? NativeModules.GebiSms : null;
export const smsAvailable = Boolean(native);

export async function enableSms() {
  if (!native) return false;
  const permission = PermissionsAndroid.PERMISSIONS.RECEIVE_SMS;
  if (await PermissionsAndroid.check(permission)) return true;
  return (
    (await PermissionsAndroid.request(permission)) ===
    PermissionsAndroid.RESULTS.GRANTED
  );
}

export async function syncSms(settings, accounts, enabled) {
  if (!native) return;
  const permitted =
    enabled &&
    (await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
    ));
  await native.configure(
    JSON.stringify({
      enabled: Boolean(permitted),
      settings: {
        voice: Boolean(settings.voice),
        voiceLanguage: settings.voiceLanguage,
        language: settings.language || "en",
        hideAmount: settings.hideAmount !== false,
        timeZone: "Africa/Addis_Ababa",
        quiet: Boolean(settings.quiet),
        quietStart: settings.quietStart,
        quietEnd: settings.quietEnd,
      },
      accounts: accounts.map((account) => ({
        bank: account.bank,
        last4: account.last4,
      })),
    }),
  );
}

export async function smsEvents() {
  if (!native) return [];
  try {
    const events = JSON.parse(await native.events());
    if (!Array.isArray(events)) return [];
    const valid = events
      .slice(0, 500)
      .filter(
        (event) =>
          event &&
          typeof event.id === "string" &&
          event.id.length > 0 &&
          event.id.length <= 100 &&
          BANKS.some((bank) => bank.id === event.bank) &&
          typeof event.reference === "string" &&
          /^[A-Za-z0-9_./:-]{5,100}$/.test(event.reference) &&
          Number.isSafeInteger(event.amountMinor) &&
          event.amountMinor > 0 &&
          event.amountMinor <= 99999999999 &&
          typeof event.at === "string" &&
          event.at.length <= 40 &&
          Number.isFinite(Date.parse(event.at)),
      )
      .map((event) => ({
        id: event.id,
        bank: event.bank,
        reference: event.reference,
        amountMinor: event.amountMinor,
        at: event.at,
        // A locally detected SMS cannot promote a receipt to verified status.
        status: "detected",
      }));
    return uniqueEvents(valid, []);
  } catch {
    return [];
  }
}

export async function clearSms() {
  if (native) await native.clear();
}
