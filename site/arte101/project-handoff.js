import { Compiler } from './vendor/mindar/mindar-image.prod.js';

const DB_NAME = 'rgvxr-arte101-projects';
const DB_VERSION = 1;
const STORE_NAME = 'experiences';
const MAX_PROJECTS = 8;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_TOTAL_STORAGE_BYTES = 50 * 1024 * 1024;

function validPointCloud(points, width, height) {
  return Array.isArray(points) && points.length <= 50000 && points.every((point) =>
    point && Number.isFinite(point.x) && Number.isFinite(point.y)
    && point.x >= 0 && point.x < width && point.y >= 0 && point.y < height);
}

function validDescriptorPoints(points, width, height) {
  return Array.isArray(points) && points.length <= 50000 && points.every((point) =>
    point && Number.isFinite(point.x) && Number.isFinite(point.y)
    && point.x >= 0 && point.x < width && point.y >= 0 && point.y < height
    && Number.isFinite(point.scale) && point.scale > 0 && Number.isFinite(point.angle)
    && typeof point.maxima === 'boolean'
    && Array.isArray(point.descriptors) && point.descriptors.length > 0
    && point.descriptors.every((value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff));
}

function validCluster(cluster, pointCount) {
  const root = cluster?.rootNode;
  if (!root || typeof root !== 'object' || Array.isArray(root)) return false;
  let visited = 0;
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || Array.isArray(node) || depth > 32 || ++visited > 10000) return false;
    if (node.centerPointIndex === null) {
      if (depth > 0) return false;
    } else {
      if (typeof node.centerPointIndex !== 'number'
          && !(typeof node.centerPointIndex === 'string' && /^(0|[1-9]\d*)$/.test(node.centerPointIndex))) return false;
      const index = Number(node.centerPointIndex);
      if (!Number.isInteger(index) || index < 0 || index >= pointCount) return false;
    }
    if (typeof node.leaf !== 'boolean') return false;
    if (node.leaf) {
      return Array.isArray(node.pointIndexes) && node.pointIndexes.length <= pointCount
        && (node.pointIndexes.length > 0 || pointCount === 0)
        && node.pointIndexes.every((index) => Number.isInteger(index) && index >= 0 && index < pointCount);
    }
    return Array.isArray(node.children) && node.children.length > 0
      && node.children.length <= pointCount && node.children.every((child) => visit(child, depth + 1));
  };
  return visit(root, 0);
}

export function validateMindTarget(buffer) {
  let targets;
  try {
    targets = new Compiler().importData(buffer);
  } catch {
    throw new Error('This is not a valid MindAR target. Compile the current poster in the live viewer.');
  }
  const target = targets?.[0];
  const image = target?.targetImage;
  const validDimension = (value) => Number.isInteger(value) && value > 0 && value <= 4096;
  const validScale = (value) => Number.isFinite(value) && value > 0;
  const matching = target?.matchingData;
  const tracking = target?.trackingData;
  const validMatching = Array.isArray(matching) && matching.length > 0 && matching.length <= 32 && matching.every((level) =>
    validDimension(level?.width) && validDimension(level?.height) && validScale(level?.scale)
    && validDescriptorPoints(level?.maximaPoints, level.width, level.height)
    && validDescriptorPoints(level?.minimaPoints, level.width, level.height)
    && validCluster(level.maximaPointsCluster, level.maximaPoints.length)
    && validCluster(level.minimaPointsCluster, level.minimaPoints.length));
  const validTracking = Array.isArray(tracking) && tracking.length === 2 && tracking.every((level) =>
    validDimension(level?.width) && validDimension(level?.height) && validScale(level?.scale)
    && ArrayBuffer.isView(level?.data) && level.data.length === level.width * level.height
    && validPointCloud(level?.points, level.width, level.height));
  if (targets.length !== 1 || !validDimension(image?.width) || !validDimension(image?.height)
      || image.width * image.height > 4_194_304 || !validMatching || !validTracking
      || tracking[1].points.length === 0) {
    throw new Error('This is not a valid single-image MindAR target. Compile the current poster in the live viewer.');
  }
  return target;
}

function getExperienceBytes(experience) {
  const blobs = [experience.artwork, experience.model, experience.animatedMedia, ...(experience.swatches || [])];
  const binaryBytes = blobs.reduce((total, blob) => total + (blob instanceof Blob ? blob.size : 0), 0)
    + (experience.mindTarget instanceof ArrayBuffer ? experience.mindTarget.byteLength : 0);
  const textBytes = new TextEncoder().encode([
    experience.tracedSvg || '',
    JSON.stringify(experience.layerTextureAssignments || {}),
    JSON.stringify(experience.settings || {}),
  ].join('\n')).byteLength;
  return binaryBytes + textBytes;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Browser storage is unavailable. Enable site storage, then retry.'));
  });
}

function transactionError(tx, fallback) {
  if (tx.error?.name === 'QuotaExceededError') {
    return new Error('Browser storage is full. Remove large media and retry.');
  }
  return new Error(fallback);
}

export async function saveArExperience(experience, maxProjectBytes, maxStorageBytes, existingId = '') {
  if (!Number.isFinite(maxProjectBytes) || maxProjectBytes < 1 || !Number.isFinite(maxStorageBytes) || maxStorageBytes < 1) {
    throw new Error('The AR storage limits did not load. Reload the studio before opening AR.');
  }
  const experienceBytes = getExperienceBytes(experience);
  maxStorageBytes = Math.min(maxStorageBytes, MAX_TOTAL_STORAGE_BYTES);
  if (experienceBytes > maxProjectBytes) {
    throw new Error(`This AR project uses ${(experienceBytes / (1024 * 1024)).toFixed(1)} MB. The per-project limit is ${(maxProjectBytes / (1024 * 1024)).toFixed(0)} MB. Reduce the video or GIF size.`);
  }
  if (experienceBytes > maxStorageBytes) {
    throw new Error('This AR project exceeds the studio project-file budget. Reduce its media size.');
  }

  const db = await openDatabase();
  let id = '';
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const cursorRequest = store.openCursor();
      const records = [];
      let validationError = null;
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (cursor) {
          records.push({
            id: cursor.primaryKey,
            createdAt: Number(cursor.value.createdAt) || 0,
            bytes: getExperienceBytes(cursor.value),
          });
          cursor.continue();
          return;
        }

        const now = Date.now();
        const current = records.filter((record) => record.createdAt > now - MAX_AGE_MS);
        const reusable = current.find((record) => record.id === existingId);
        id = reusable ? existingId : crypto.randomUUID();
        const retained = current.filter((record) => record.id !== id);
        const currentBytes = retained.reduce((total, record) => total + record.bytes, experienceBytes);
        if (retained.length >= MAX_PROJECTS) {
          validationError = new Error('This browser already stores eight AR projects. Clear saved AR projects before saving a new one.');
          tx.abort();
          return;
        }
        if (currentBytes > maxStorageBytes) {
          validationError = new Error('Browser AR storage is full. Clear saved AR projects or reduce media size before saving.');
          tx.abort();
          return;
        }
        for (const record of records) {
          if (record.createdAt <= now - MAX_AGE_MS) store.delete(record.id);
        }
        store.put({ ...experience, id, createdAt: now, byteLength: experienceBytes });
      };
      cursorRequest.onerror = () => reject(cursorRequest.error || new Error('Could not inspect saved AR projects.'));
      tx.oncomplete = resolve;
      tx.onerror = () => reject(transactionError(tx, 'Could not save the AR project.'));
      tx.onabort = () => reject(validationError || transactionError(tx, 'Browser storage cancelled the save.'));
    });
  } finally {
    db.close();
  }
  return id;
}

export async function clearArExperiences() {
  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = resolve;
      tx.onerror = () => reject(transactionError(tx, 'Could not clear saved AR projects.'));
      tx.onabort = () => reject(transactionError(tx, 'Could not clear saved AR projects.'));
    });
  } finally {
    db.close();
  }
}

export async function readArExperience(id) {
  if (!id) return null;
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const cursorRequest = store.openCursor();
      let record = null;
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) return;
        const value = cursor.value;
        const createdAt = Number(value.createdAt) || 0;
        if (createdAt <= Date.now() - MAX_AGE_MS) {
          cursor.delete();
        } else if (cursor.primaryKey === id) {
          record = value;
        }
        cursor.continue();
      };
      cursorRequest.onerror = () => reject(cursorRequest.error || new Error('Could not inspect saved AR projects.'));
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(transactionError(tx, 'Could not load this AR project.'));
      tx.onabort = () => reject(transactionError(tx, 'Browser storage cancelled the project load.'));
    });
  } finally {
    db.close();
  }
}
