import { LEGACY, STORAGE_PREFIX } from './brand'

export const PREFS_KEY = `${STORAGE_PREFIX}prefs`

/** Set once the saved settings and drafts have been copied over, so a draft deleted later never comes back. */
export const STORAGE_MOVED_KEY = `${STORAGE_PREFIX}storage-moved`

/**
 * Runs before first paint so the page never flashes the wrong theme. First, once per browser, it copies saved settings
 * and drafts kept under the older key prefix to the current one (a key already saved under the current name wins). The
 * older keys stay, so going back to a version from before the rename still finds them.
 */
export const THEME_SCRIPT = `(function(){try{[localStorage,sessionStorage].forEach(function(s){if(s.getItem('${STORAGE_MOVED_KEY}'))return;for(var i=s.length-1;i>=0;i--){var k=s.key(i);if(k&&k.indexOf('${LEGACY.storage}')===0){var n='${STORAGE_PREFIX}'+k.slice(${LEGACY.storage.length});if(s.getItem(n)===null)s.setItem(n,s.getItem(k))}}s.setItem('${STORAGE_MOVED_KEY}','1')})}catch(e){}try{var p=JSON.parse(localStorage.getItem('${PREFS_KEY}')||'{}');var t=p.theme||'light';if(t==='system')t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';document.documentElement.dataset.theme=t;}catch(e){document.documentElement.dataset.theme='light'}})()`
