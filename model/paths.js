import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export const PLUGIN_ROOT = path.resolve(__dirname, '..')
export const PLUGIN_NAME = path.basename(PLUGIN_ROOT)
export const APPS_DIR = path.join(PLUGIN_ROOT, 'apps')
export const CONFIG_DIR = path.join(PLUGIN_ROOT, 'config')
export const DEFAULT_CONFIG_FILE = path.join(CONFIG_DIR, 'default_config', 'config.yaml')
export const USER_CONFIG_DIR = path.join(CONFIG_DIR, 'config')
export const USER_CONFIG_FILE = path.join(USER_CONFIG_DIR, 'config.yaml')
export const DATA_DIR = path.join(PLUGIN_ROOT, 'data')
export const RESOURCES_DIR = path.join(PLUGIN_ROOT, 'resources')
export const HTML_DIR = path.join(RESOURCES_DIR, 'html')
export const CSS_DIR = path.join(RESOURCES_DIR, 'css')
export const IMAGES_DIR = path.join(RESOURCES_DIR, 'images')
