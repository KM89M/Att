export type AttendanceSourceType = 'camera' | 'upload' | 'sample' | 'manual';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface ScannedStudentRow {
  tempId: string;
  studentName: string;
  signed: boolean;
  signatureNote: string;
  confidence: ConfidenceLevel;
}

export interface ScannedAttendanceDraft {
  isValidAttendanceSheet: boolean;
  date: string;
  subjectName: string;
  instructorName: string;
  department: string;
  notes: string;
  sourceType: AttendanceSourceType;
  students: ScannedStudentRow[];
  rawOcrText?: string;
}

export interface AttendanceSession {
  id: string;
  ownerId: string;
  date: string;
  subjectName: string;
  instructorName: string;
  department: string;
  notes: string;
  totalStudents: number;
  presentCount: number;
  absentCount: number;
  sourceType: AttendanceSourceType;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AttendanceRecord {
  id: string;
  ownerId: string;
  sessionId: string;
  date: string;
  subjectName: string;
  instructorName: string;
  studentName: string;
  signed: boolean;
  signatureNote: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export type ReportPeriod = 'daily' | 'weekly' | 'monthly' | 'custom';

export interface StudentSummaryRow {
  studentName: string;
  subjectName: string;
  totalSessions: number;
  presentSessions: number;
  absentSessions: number;
  attendanceRate: number;
  lastDate: string;
}

export type SupportedDocType = 'pdf' | 'docx' | 'xlsx' | 'pptx';

export interface DocumentStructuredRow {
  studentName: string;
  status: string;
  signed: boolean;
  note: string;
}

export interface DocumentAnalysisResult {
  fileName: string;
  fileType: SupportedDocType;
  mimeType: string;
  summary: string;
  keyPoints: string[];
  detectedMetadata: {
    title: string;
    date: string;
    subjectName: string;
    instructorName: string;
    department: string;
  };
  containsAttendanceData: boolean;
  extractedRows: DocumentStructuredRow[];
  extractedTextPreview: string;
}

export interface DocumentChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
}

export interface SemanticSearchCandidate {
  id: string;
  kind: 'session' | 'student' | 'document';
  title: string;
  subtitle: string;
  contentText: string;
  date?: string;
  meta?: Record<string, string | number | boolean>;
}

export interface SemanticSearchMatch extends SemanticSearchCandidate {
  score: number;
  similarityPercent: number;
}

export interface LiveTranscriptEntry {
  id: string;
  role: 'user' | 'model';
  text: string;
  timestamp: number;
}

