# Course Enrollment APIs

> **Base URL**: `http://localhost:3000/api`  
> **Auth**: All routes require `Authorization: Bearer <token>`. Extra/reappear enrollment, sync, and drop operations additionally require an admin token.

---

## Table of Contents

1. [List Course Offerings and Enrollment Counts](#list-course-offerings-and-enrollment-counts)
2. [Get Enrollment Details](#get-enrollment-details)
3. [List Students in a Course Allocation](#list-students-in-a-course-allocation)
4. [List a Student's Course Enrollments](#list-a-students-course-enrollments)
5. [Get Available Allocations for a Student Record](#get-available-allocations-for-a-student-record)
6. [Create an Extra Enrollment](#create-an-extra-enrollment)
7. [Create a Reappear Enrollment](#create-a-reappear-enrollment)
8. [Synchronize Enrollments](#synchronize-enrollments)
9. [Drop an Enrollment](#drop-an-enrollment)

---

### List Course Offerings and Enrollment Counts

```http
GET /api/course-enrollments?academicSessionId=uuid&batchId=uuid&semesterId=uuid&sectionId=uuid&courseId=uuid&page=1&limit=20
```

Optional filters: `academicSessionId`, `batchId`, `semesterId`, `sectionId`,
`courseId`, `allocationStatus` (`active` or `inactive`), and `search`. Pagination
defaults to `page=1`, `limit=20` (maximum `100`). `sortBy` accepts `courseName`,
`courseCode`, `creditHours`, `facultyName`, or `createdAt`; `sortOrder` accepts
`asc` or `desc`.

---

### Get Enrollment Details

```http
GET /api/course-enrollments/:id
```

---

### List Students in a Course Allocation

```http
GET /api/course-enrollments/:allocationId/students?search=jane&status=enrolled&page=1&limit=20
```

Optional filters: `search`, `status` (`enrolled`, `dropped`, `completed`,
`failed`, or `reappear`), and `isExtra`. Pagination defaults to `page=1`,
`limit=20` (maximum `100`). `sortBy` accepts `studentName`,
`registrationNumber`, or `enrolledAt`; `sortOrder` accepts `asc` or `desc`.

---

### List a Student's Course Enrollments

```http
GET /api/students/:studentId/course-enrollments?academicSessionId=uuid&status=enrolled&page=1&limit=20
```

Optional filters: `academicSessionId`, `allSessions=true`, and `status`
(`enrolled`, `dropped`, `completed`, `failed`, or `reappear`). Pagination
defaults to `page=1`, `limit=20` (maximum `100`). `sortBy` accepts
`courseName` or `enrolledAt`; `sortOrder` accepts `asc` or `desc`.

---

### Get Available Allocations for a Student Record

```http
GET /api/course-enrollments/available-allocations/:recordId?search=law&page=1&limit=20
```

Search and pagination are optional; `page` defaults to `1` and `limit` to `20`
(maximum `100`). Returns active allocations in the record's academic session
that the student is not already enrolled in.

---

### Create an Extra Enrollment

```http
POST /api/course-enrollments/extra
Authorization: Bearer <admin-token>
Content-Type: application/json

{
  "studentAcademicRecordId": "uuid",
  "allocationId": "uuid"
}
```

---

### Create a Reappear Enrollment

```http
POST /api/course-enrollments/reappear
Authorization: Bearer <admin-token>
Content-Type: application/json

{
  "studentAcademicRecordId": "uuid",
  "allocationId": "uuid"
}
```

---

### Synchronize Enrollments

Synchronizes expected enrollments for the requested session, section, and
semester. Requires an admin token.

```http
POST /api/course-enrollments/sync
Authorization: Bearer <admin-token>
Content-Type: application/json

{
  "academicSessionId": "uuid",
  "sectionId": "uuid",
  "semesterNumber": 1
}
```

---

### Drop an Enrollment

Requires an admin token. `reason` is required and limited to 500 characters.

```http
PATCH /api/course-enrollments/:id/drop
Authorization: Bearer <admin-token>
Content-Type: application/json

{
  "reason": "Schedule conflict"
}
```
