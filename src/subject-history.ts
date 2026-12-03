import { openDB, type DBSchema } from 'idb';

interface SubjectHistory extends DBSchema {
  subjects: { key: string; value: boolean };
}

function openHistory() {
  return openDB<SubjectHistory>('lectern-subject-history', 1, {
    upgrade(database) {
      database.createObjectStore('subjects');
    },
  });
}

export async function listSubjectHistory(): Promise<string[]> {
  const database = await openHistory();
  try {
    return await database.getAllKeys('subjects');
  } finally {
    database.close();
  }
}

export async function rememberSubjects(subjects: string[]): Promise<void> {
  const names = [...new Set(subjects.map((name) => name.trim()).filter(Boolean))];
  if (!names.length) return;
  const database = await openHistory();
  try {
    const tx = database.transaction('subjects', 'readwrite');
    await Promise.all([tx.done, ...names.map((name) => tx.store.put(true, name))]);
  } finally {
    database.close();
  }
}
