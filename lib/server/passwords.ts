import "server-only";
import { randomInt } from "node:crypto";

// Без похожих символов (0/O, 1/l/I), чтобы временный пароль легко продиктовать сотруднику.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** Временный пароль: криптостойкий генератор, есть буквы и цифры. */
export function generateTempPassword(length = 14): string {
  let value = "";
  do {
    value = Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  } while (!/\d/.test(value) || !/[A-Za-z]/.test(value));
  return value;
}
