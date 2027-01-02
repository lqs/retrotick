const MEDIA_EXTENSIONS = new Set([
  'mid', 'midi', 'rmi', 'kar', 'wav', 'avi',
  'mp3', 'mp4', 'm4a', 'm4v', 'aac', 'ogg', 'oga', 'ogv', 'opus', 'flac', 'weba', 'webm', 'mov', 'mkv', 'aif', 'aiff', 'au',
  'mpg', 'mpeg', 'wma', 'wmv', 'asf',
]);
export const isMediaFile = (name: string): boolean => MEDIA_EXTENSIONS.has(name.toLowerCase().split('.').pop() ?? '');
/** For the file dialog */
export const MEDIA_PATTERN = [...MEDIA_EXTENSIONS].map(extension => `*.${extension}`).join(';');
