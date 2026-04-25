import type { GenerationContext } from "../types";
import { nameBases } from "./name-bases";

type MarkovChain = Record<string, string[]>;

const chainCache = new Map<number, MarkovChain>();

const isVowel = (value: string): boolean => /[aeiouy]/i.test(value);

const last = <T>(values: readonly T[]): T | undefined =>
  values[values.length - 1];

const pick = <T>(values: readonly T[], random: () => number): T =>
  values[Math.floor(random() * values.length)] as T;

const getChain = (base: number): MarkovChain => {
  const cached = chainCache.get(base);
  if (cached) return cached;

  const data = nameBases[base];
  if (!data) return { "": [""] };

  const chain: MarkovChain = {};
  for (const rawName of data.names.split(",")) {
    const name = rawName.trim().toLowerCase();
    const basic = !/[^\x20-\x7e]/.test(name);

    for (
      let index = -1, syllable = "";
      index < name.length;
      index += syllable.length || 1, syllable = ""
    ) {
      const prev = name[index] || "";
      let hasVowel = 0;

      for (
        let cursor = index + 1;
        name[cursor] && syllable.length < 5;
        cursor += 1
      ) {
        const current = name[cursor] ?? "";
        const next = name[cursor + 1] ?? "";
        syllable += current;
        if (syllable === " " || syllable === "-") break;
        if (!next || next === " " || next === "-") break;
        if (isVowel(current)) hasVowel = 1;
        if (current === "y" && next === "e") continue;
        if (basic) {
          if (current === "o" && next === "o") continue;
          if (current === "e" && next === "e") continue;
          if (current === "a" && next === "e") continue;
          if (current === "c" && next === "h") continue;
        }
        if (hasVowel && isVowel(name[cursor + 2] ?? "")) break;
      }

      const bucket = chain[prev] ?? [];
      bucket.push(syllable);
      chain[prev] = bucket;
    }
  }

  chainCache.set(base, chain);
  return chain;
};

const getBase = (
  base: number,
  random: () => number,
  min?: number,
  max?: number,
  dupl?: string,
): string => {
  const data = nameBases[base];
  if (!data) return "ERROR";

  const chain = getChain(base);
  const minLength = min ?? data.min;
  const maxLength = max ?? data.max;
  const duplicates = dupl === undefined ? data.dupl : dupl;

  let bucket = chain[""] ?? [""];
  let current = pick(bucket, random);
  let word = "";

  for (let iteration = 0; iteration < 20; iteration += 1) {
    if (current === "") {
      if (word.length < minLength) {
        current = "";
        word = "";
        bucket = chain[""] ?? [""];
      } else {
        break;
      }
    } else {
      if (word.length + current.length > maxLength) {
        if (word.length < minLength) word += current;
        break;
      }
      bucket = chain[last(current.split("")) ?? ""] ?? chain[""] ?? [""];
    }

    word += current;
    current = pick(bucket, random);
  }

  if (["'", " ", "-"].includes(last(word.split("")) ?? "")) {
    word = word.slice(0, -1);
  }

  let name = [...word].reduce((result, char, index, chars) => {
    if (char === chars[index + 1] && !duplicates.includes(char)) return result;
    if (!result.length) return char.toUpperCase();
    if (result.slice(-1) === "-" && char === " ") return result;
    if (result.slice(-1) === " " || result.slice(-1) === "-") {
      return result + char.toUpperCase();
    }
    if (char === "a" && chars[index + 1] === "e") return result;
    if (
      index + 2 < chars.length &&
      char === chars[index + 1] &&
      char === chars[index + 2]
    ) {
      return result;
    }
    return result + char;
  }, "");

  if (name.split(" ").some((part) => part.length < 2)) {
    name = name
      .split(" ")
      .map((part, index) => (index ? part.toLowerCase() : part))
      .join("");
  }

  if (name.length < 2) {
    name = pick(data.names.split(","), random);
  }

  return name;
};

const countDraws = (
  random: () => number,
  callback: (countingRandom: () => number) => string,
): number => {
  let draws = 0;
  const countingRandom = (): number => {
    draws += 1;
    return random();
  };
  callback(countingRandom);
  return draws;
};

export const consumeCultureShortNameDraws = (
  context: GenerationContext,
  cultureId: number,
): number => {
  const base = context.internal.cultureBases?.[cultureId] ?? 0;
  if (!base || !nameBases[base]) return 0;
  const data = nameBases[base];
  const min = data.min - 1;
  const max = Math.max(data.max - 2, min);
  return countDraws(context.random, (random) =>
    getBase(base, random, min, max, ""),
  );
};

export const consumeCultureNameDraws = (
  context: GenerationContext,
  cultureId: number,
): number => {
  const base = context.internal.cultureBases?.[cultureId] ?? 0;
  if (!base || !nameBases[base]) return 0;
  return countDraws(context.random, (random) => getBase(base, random));
};
