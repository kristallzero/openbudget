// Supported ISO codes and precision follow the server money contract.
const precision: Record<string, number> = {};
"BHD IQD JOD KWD LYD OMR TND".split(" ").forEach((code) => { precision[code] = 3; });
"BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split(" ").forEach((code) => { precision[code] = 0; });
"AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CNY COP CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD UYU UZS VED VES WST YER ZAR ZMW ZWG".split(" ").forEach((code) => { precision[code] = 2; });
export const currencies = Object.keys(precision).sort();
export function localizeDecimal(value: string, language: "en" | "ru"): string {
  return language === "ru" ? value.replace(".", ",") : value;
}
export function rateSourceLabel(source: string, language: "en" | "ru"): string {
  const labels: Record<string, [string, string]> = { identity: ["Same currency", "Одинаковые валюты"], frankfurter: ["Frankfurter", "Frankfurter"], manual: ["Manual", "Вручную"], imported: ["Imported, unverified", "Из файла, не проверено"] };
  return labels[source]?.[language === "ru" ? 1 : 0] ?? source;
}
export function normalizeAmount(draft: string, currency: string): string | undefined {
  const scale = precision[currency];
  const value = draft.trim().replace(",", ".");
  if (scale === undefined || !/^\d+(?:\.\d+)?$/.test(value)) return undefined;
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > scale || !/[1-9]/.test(whole + fraction)) return undefined;
  const units = (whole + fraction.padEnd(scale, "0")).replace(/^0+/, "") || "0";
  if (units.length > 38) return undefined;
  const normalizedWhole = whole.replace(/^0+(?=\d)/, "");
  return scale ? `${normalizedWhole}.${fraction.padEnd(scale, "0")}` : normalizedWhole;
}
export function displayAmount(value: string, currency: string, language: "en" | "ru"): string {
  const [whole, fraction] = value.split(".");
  const negative = whole.startsWith("-");
  const digits = negative ? whole.slice(1) : whole;
  const grouped = new Intl.NumberFormat(language === "ru" ? "ru-RU" : "en-US", { maximumFractionDigits: 0 }).format(BigInt(digits || "0"));
  const symbol = new Intl.NumberFormat(language === "ru" ? "ru-RU" : "en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((part) => part.type === "currency")?.value ?? currency;
  return `${negative ? "-" : ""}${grouped}${fraction ? (language === "ru" ? "," : ".") + fraction : ""}${symbol}`;
}
export function normalizeAmountBound(draft: string): string | undefined {
  const value = draft.trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,3})?$/.test(value)) return undefined;
  const [whole, fraction = ""] = value.split(".");
  if (whole.replace(/^0+/, "").length > 38) return undefined;
  return `${whole.replace(/^0+(?=\d)/, "")}.${fraction.padEnd(3, "0")}`;
}
export function currencyLabel(currency: string, language: "en" | "ru"): string {
  const locale = language === "ru" ? "ru-RU" : "en-US";
  const symbol = new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((part) => part.type === "currency")?.value ?? currency;
  const name = new Intl.DisplayNames([locale], { type: "currency" }).of(currency) ?? currency;
  return `${name} · ${symbol} (${currency})`;
}
export function currencySymbol(currency: string, language: "en" | "ru"): string {
  return new Intl.NumberFormat(language === "ru" ? "ru-RU" : "en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((part) => part.type === "currency")?.value ?? currency;
}
