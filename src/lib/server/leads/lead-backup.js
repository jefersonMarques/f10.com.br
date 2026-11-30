import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

/** @type {Map<string, Promise<void>>} */
const pendingLeadWrites = new Map();

/**
 * @param {string} filePath
 * @param {unknown} lead
 */
async function appendLeadToFile(filePath, lead) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });

  let list = [];
  let fileMode = 0o600;

  try {
    const content = await fs.readFile(filePath, "utf-8");
    const parsed = JSON.parse(content);
    if (!Array.isArray(parsed)) throw new Error("Invalid lead backup format");
    list = parsed;
    fileMode = (await fs.stat(filePath)).mode & 0o777;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") {
      throw error;
    }
  }

  list.push(lead);
  const temporaryPath = filePath + "." + randomUUID() + ".tmp";

  try {
    await fs.writeFile(temporaryPath, JSON.stringify(list, null, 2), {
      encoding: "utf-8",
      flag: "wx",
      mode: fileMode,
    });
    await fs.chmod(temporaryPath, fileMode);
    await fs.rename(temporaryPath, filePath);
  } finally {
    await fs.unlink(temporaryPath).catch(() => {});
  }
}

/**
 * @param {string} filePath
 * @param {unknown} lead
 */
export async function queueLeadWrite(filePath, lead) {
  const previousWrite = pendingLeadWrites.get(filePath) ?? Promise.resolve();
  const currentWrite = previousWrite
    .catch(() => {})
    .then(() => appendLeadToFile(filePath, lead));

  pendingLeadWrites.set(filePath, currentWrite);

  try {
    await currentWrite;
  } finally {
    if (pendingLeadWrites.get(filePath) === currentWrite) {
      pendingLeadWrites.delete(filePath);
    }
  }
}
