import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  AttendanceRecord,
  AttendanceSession,
  ScannedAttendanceDraft,
} from '../types';

function makeSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`.replace(/[^a-zA-Z0-9_\-]/g, '');
}

function sanitizeStr(val: string, maxLen: number, fallback = ''): string {
  const trimmed = String(val ?? '').trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

function sanitizeDate(val: string): string {
  const trimmed = String(val ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function tsToMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  return Date.now();
}

export async function ensureUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  try {
    const userRef = doc(db, 'users', user.uid);
    const snap = await getDoc(userRef);
    const displayName = sanitizeStr(user.displayName || user.email || 'مستخدم', 120, 'مستخدم');
    const email = sanitizeStr(user.email || 'user@example.com', 254, 'user@example.com');

    if (!snap.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        displayName,
        email,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existingData = snap.data();
      if (existingData.displayName !== displayName || existingData.email !== email) {
        await updateDoc(userRef, {
          displayName,
          email,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchUserAttendanceData(uid: string): Promise<{
  sessions: AttendanceSession[];
  records: AttendanceRecord[];
}> {
  const sessionsPath = 'attendance_sessions';
  const recordsPath = 'attendance_records';
  let sessions: AttendanceSession[] = [];
  let records: AttendanceRecord[] = [];

  try {
    const sq = query(
      collection(db, sessionsPath),
      where('ownerId', '==', uid),
      limit(200)
    );
    const sSnap = await getDocs(sq);
    sessions = sSnap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId ?? ''),
          date: String(data.date ?? ''),
          subjectName: String(data.subjectName ?? ''),
          instructorName: String(data.instructorName ?? ''),
          department: String(data.department ?? ''),
          notes: String(data.notes ?? ''),
          totalStudents: Number(data.totalStudents ?? 0),
          presentCount: Number(data.presentCount ?? 0),
          absentCount: Number(data.absentCount ?? 0),
          sourceType: (data.sourceType ?? 'upload') as AttendanceSession['sourceType'],
          createdAtMs: tsToMs(data.createdAt),
          updatedAtMs: tsToMs(data.updatedAt),
        };
      })
      .sort((a, b) => {
        if (b.date !== a.date) return b.date.localeCompare(a.date);
        return b.createdAtMs - a.createdAtMs;
      });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, sessionsPath);
  }

  try {
    const rq = query(
      collection(db, recordsPath),
      where('ownerId', '==', uid),
      limit(1500)
    );
    const rSnap = await getDocs(rq);
    records = rSnap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId ?? ''),
          sessionId: String(data.sessionId ?? ''),
          date: String(data.date ?? ''),
          subjectName: String(data.subjectName ?? ''),
          instructorName: String(data.instructorName ?? ''),
          studentName: String(data.studentName ?? ''),
          signed: Boolean(data.signed),
          signatureNote: String(data.signatureNote ?? ''),
          createdAtMs: tsToMs(data.createdAt),
          updatedAtMs: tsToMs(data.updatedAt),
        };
      })
      .sort((a, b) => {
        if (b.date !== a.date) return b.date.localeCompare(a.date);
        return a.studentName.localeCompare(b.studentName, 'ar');
      });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, recordsPath);
  }

  return { sessions, records };
}

export async function saveScannedAttendance(
  uid: string,
  draft: ScannedAttendanceDraft
): Promise<string> {
  const sessionId = makeSafeId('sess');
  const cleanDate = sanitizeDate(draft.date);
  const cleanSubject = sanitizeStr(draft.subjectName, 160, 'مادة غير محددة');
  const cleanInstructor = sanitizeStr(draft.instructorName, 160, 'تدريسي غير محدد');
  const cleanDept = sanitizeStr(draft.department, 160, '');
  const cleanNotes = sanitizeStr(draft.notes, 1000, '');

  const validStudents = draft.students
    .map((s) => ({
      studentName: sanitizeStr(s.studentName, 160),
      signed: Boolean(s.signed),
      signatureNote: sanitizeStr(s.signatureNote, 300, ''),
    }))
    .filter((s) => s.studentName.length > 0)
    .slice(0, 450);

  const totalStudents = validStudents.length;
  const presentCount = validStudents.filter((s) => s.signed).length;
  const absentCount = totalStudents - presentCount;

  try {
    const batch = writeBatch(db);
    const sessionRef = doc(db, 'attendance_sessions', sessionId);
    batch.set(sessionRef, {
      ownerId: uid,
      date: cleanDate,
      subjectName: cleanSubject,
      instructorName: cleanInstructor,
      department: cleanDept,
      notes: cleanNotes,
      totalStudents,
      presentCount,
      absentCount,
      sourceType: draft.sourceType,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const st of validStudents) {
      const recordId = makeSafeId('rec');
      const recRef = doc(db, 'attendance_records', recordId);
      batch.set(recRef, {
        ownerId: uid,
        sessionId,
        date: cleanDate,
        subjectName: cleanSubject,
        instructorName: cleanInstructor,
        studentName: st.studentName,
        signed: st.signed,
        signatureNote: st.signatureNote,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
    return sessionId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `attendance_sessions/${sessionId}`);
  }
}

export async function toggleRecordSignedStatus(
  session: AttendanceSession,
  record: AttendanceRecord,
  allSessionRecords: AttendanceRecord[]
): Promise<void> {
  const nextSigned = !record.signed;
  const nextPresent = allSessionRecords.reduce((acc, r) => {
    const isSigned = r.id === record.id ? nextSigned : r.signed;
    return acc + (isSigned ? 1 : 0);
  }, 0);
  const totalStudents = allSessionRecords.length;
  const nextAbsent = Math.max(0, totalStudents - nextPresent);

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'attendance_records', record.id), {
      signed: nextSigned,
      signatureNote: nextSigned ? 'تم تأكيد الحضور يدوياً' : 'تم تعديله إلى غائب',
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'attendance_sessions', session.id), {
      totalStudents,
      presentCount: nextPresent,
      absentCount: nextAbsent,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `attendance_records/${record.id}`);
  }
}

export async function addStudentToExistingSession(
  uid: string,
  session: AttendanceSession,
  studentName: string,
  signed: boolean,
  allSessionRecords: AttendanceRecord[]
): Promise<void> {
  const cleanName = sanitizeStr(studentName, 160);
  if (!cleanName) return;

  const recordId = makeSafeId('rec');
  const totalStudents = allSessionRecords.length + 1;
  const presentCount =
    allSessionRecords.filter((r) => r.signed).length + (signed ? 1 : 0);
  const absentCount = totalStudents - presentCount;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'attendance_records', recordId), {
      ownerId: uid,
      sessionId: session.id,
      date: session.date,
      subjectName: session.subjectName,
      instructorName: session.instructorName,
      studentName: cleanName,
      signed,
      signatureNote: signed ? 'إضافة يدوية — حاضر' : 'إضافة يدوية — غائب',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'attendance_sessions', session.id), {
      totalStudents,
      presentCount,
      absentCount,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `attendance_records/${recordId}`);
  }
}

export async function updateSessionMetadata(
  session: AttendanceSession,
  sessionRecords: AttendanceRecord[],
  updates: {
    date: string;
    subjectName: string;
    instructorName: string;
    department: string;
    notes: string;
  }
): Promise<void> {
  const cleanDate = sanitizeDate(updates.date);
  const cleanSubject = sanitizeStr(updates.subjectName, 160, session.subjectName);
  const cleanInstructor = sanitizeStr(updates.instructorName, 160, session.instructorName);
  const cleanDept = sanitizeStr(updates.department, 160, '');
  const cleanNotes = sanitizeStr(updates.notes, 1000, '');

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'attendance_sessions', session.id), {
      date: cleanDate,
      subjectName: cleanSubject,
      instructorName: cleanInstructor,
      department: cleanDept,
      notes: cleanNotes,
      updatedAt: serverTimestamp(),
    });

    for (const rec of sessionRecords) {
      batch.update(doc(db, 'attendance_records', rec.id), {
        date: cleanDate,
        subjectName: cleanSubject,
        instructorName: cleanInstructor,
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `attendance_sessions/${session.id}`);
  }
}

export async function deleteAttendanceSession(
  sessionId: string,
  sessionRecords: AttendanceRecord[]
): Promise<void> {
  try {
    const batch = writeBatch(db);
    for (const rec of sessionRecords) {
      batch.delete(doc(db, 'attendance_records', rec.id));
    }
    batch.delete(doc(db, 'attendance_sessions', sessionId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `attendance_sessions/${sessionId}`);
  }
}
