// 画面が使う本番のデータ管理層（単一の正本）。起動時に localStorage から読み込む（storage.js 経由）。
// 仮データ（OLL/PLL/F2L等）は本番に含めない。自動検証用データは app/scripts/test-data.mjs。
import { createStorage } from "./storage.js";
import { createDataStore } from "./data-store.js";
import { APP_VERSION } from "../core/app-info.js";

export { STATUSES, INITIAL_MODES, newInitialState, defaultSettings } from "./data-store.js";

const s = createDataStore({ storage: createStorage({ appVersion: APP_VERSION }) });

export const getLoadError = s.getLoadError;
export const retryLoad = s.retryLoad;
export const listGroups = s.listGroups;
export const getGroup = s.getGroup;
export const addGroup = s.addGroup;
export const renameGroup = s.renameGroup;
export const deleteGroup = s.deleteGroup;
export const moveGroup = s.moveGroup;
export const reorderGroups = s.reorderGroups;
export const countAlgorithms = s.countAlgorithms;
export const listAlgorithms = s.listAlgorithms;
export const cycleStatus = s.cycleStatus;
export const moveAlgorithm = s.moveAlgorithm;
export const reorderAlgorithms = s.reorderAlgorithms;
export const getAlgorithm = s.getAlgorithm;
export const validateAlgorithm = s.validateAlgorithm;
export const addAlgorithm = s.addAlgorithm;
export const updateAlgorithm = s.updateAlgorithm;
export const setGroupThumbnailSettings = s.setGroupThumbnailSettings;
export const setAlgorithmThumbnailOverride = s.setAlgorithmThumbnailOverride;
export const deleteAlgorithm = s.deleteAlgorithm;
export const getSettings = s.getSettings;
export const validateSettings = s.validateSettings;
export const updateSettings = s.updateSettings;
export const getListMode = s.getListMode;
export const setListMode = s.setListMode;
export const getData = s.getData;
export const restoreData = s.restoreData;
export const snapshotPersisted = s.snapshotPersisted;
