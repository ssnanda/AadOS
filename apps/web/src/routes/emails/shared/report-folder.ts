// Directory handles are origin-scoped. Never request access to the project root.
type Folder = FileSystemDirectoryHandle & {
  queryPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
};
function savedFolder(folder?: Folder): Promise<Folder | undefined> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('aados-receipt-export',1);
    request.onupgradeneeded = () => request.result.createObjectStore('folders');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('folders', folder ? 'readwrite' : 'readonly');
      const store = tx.objectStore('folders');
      const read = store.get('shop');
      if (folder) store.put(folder,'shop');
      tx.oncomplete = () => { db.close(); resolve(folder || read.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

export async function connectReports() {
  const picker = (window as Window & { showDirectoryPicker?: (opt: {mode:'readwrite'}) => Promise<Folder> }).showDirectoryPicker;
  if (!picker) throw new Error('Use Chrome or Edge over HTTPS or localhost for folder access.');
  const folder = await picker.call(window,{mode:'readwrite'});
  if (folder.name !== 'parser-reports' || !(await folder.getFileHandle('.aados-reports').catch(() => null)))
    throw new Error('Choose /Users/sandip/Projects/aados/parser-reports.');
  await savedFolder(folder);
}

export async function reportWriter() {
  const folder = await savedFolder();
  if (!folder || await folder.queryPermission({mode:'readwrite'}) !== 'granted') return null;
  return async (id: string, content: string) => {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid report identifier');
    const file = await folder.getFileHandle('receipt-' + id + '.json',{create:true});
    const current = await file.getFile();
    if (current.size) {
      if (await current.text() === content) return;
      throw new Error('Report file already exists with different contents.');
    }
    const stream = await file.createWritable();
    await stream.write(content);
    await stream.close();
  };
}
