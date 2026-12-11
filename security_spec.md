# Security Specification — Smart Attendance System

## 1. Data Invariants
1. **Owner Isolation**: Every `AttendanceSession` and `AttendanceRecord` belongs strictly to a single authenticated and email-verified user (`ownerId == request.auth.uid`). No cross-user read, list, update, or delete is permitted.
2. **PII Isolation**: User profiles (`users/{userId}`) contain `email` and `displayName` and are strictly readable and writable only by `userId == request.auth.uid`. `list` is explicitly disabled (`allow list: if false`).
3. **Referential Integrity (Master Gate)**: Every `AttendanceRecord` must reference an existing or atomically created `AttendanceSession` (`sessionId`) whose `ownerId` matches `request.auth.uid`. Orphaned records or records attached to another user's session are rejected.
4. **Immutable Ownership & Temporal Integrity**: `ownerId`, `sessionId`, `sourceType`, and `createdAt` cannot be modified after creation. `createdAt` and `updatedAt` must equal `request.time`.
5. **Counter & Schema Consistency**: `presentCount + absentCount == totalStudents` with bounded string lengths and strict key allowlists (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update).

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Create Session**: `request.auth == null` writing to `/attendance_sessions/s1` -> `PERMISSION_DENIED`.
2. **Unverified Email Create Session**: `request.auth.token.email_verified == false` writing to `/attendance_sessions/s1` -> `PERMISSION_DENIED`.
3. **Identity Spoofing on Session**: Authenticated user `u1` creates `/attendance_sessions/s1` with `ownerId: "u2"` -> `PERMISSION_DENIED`.
4. **Shadow Ghost Field on Session**: Authenticated user `u1` creates `/attendance_sessions/s1` with extra key `isAdmin: true` -> `PERMISSION_DENIED`.
5. **Client-Forged Timestamp**: Authenticated user `u1` creates `/attendance_sessions/s1` with past `createdAt` instead of `request.time` -> `PERMISSION_DENIED`.
6. **Math Mismatch / Value Poisoning**: `presentCount: 10, absentCount: 2, totalStudents: 5` -> `PERMISSION_DENIED`.
7. **ID Poisoning (1KB ID)**: Creating `/attendance_sessions/${'a'.repeat(300)}` -> `PERMISSION_DENIED`.
8. **Cross-User PII Read / List**: User `u2` calls `get` or `list` on `/users/u1` or `/users` -> `PERMISSION_DENIED`.
9. **Orphaned Record Injection**: User `u1` creates `/attendance_records/r1` with non-existent `sessionId: "missing"` -> `PERMISSION_DENIED`.
10. **Cross-Tenant Session Hijack via Record**: User `u1` creates `/attendance_records/r1` referencing `sessionId` owned by `u2` -> `PERMISSION_DENIED`.
11. **Immutable Field Mutation**: User `u1` updates `/attendance_records/r1` changing `sessionId` or `ownerId` -> `PERMISSION_DENIED`.
12. **Blanket Query Scraping**: User `u2` runs `list` on `/attendance_sessions` without filtering `ownerId == "u2"` -> `PERMISSION_DENIED`.
