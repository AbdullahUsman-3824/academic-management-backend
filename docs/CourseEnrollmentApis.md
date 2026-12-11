# Course Enrollment APIs

> **Base URL**: `http://localhost:3000`
> **Auth**: All routes require `Authorization: Bearer <token>`. Extra/reappear enrollment, sync, and drop operations additionally require an admin token.

---

## Table of Contents

1. [List Course Offerings and Enrollment Counts](#list-course-offerings-and-enrollment-counts)
2. [Get Enrollment Details](#get-enrollment-details)
3. [List Students in a Course Allocation](#list-students-in-a-course-allocation)
4. [Create an Extra or Reappear Enrollment](#create-an-extra-or-reappear-enrollment)
5. [Synchronize Enrollments](#synchronize-enrollments)
6. [Drop an Enrollment](#drop-an-enrollment)
7. [Lookups](#lookups)

---

## List Course Offerings and Enrollment Counts

```http
GET /course-enrollments?academicSessionId=uuid&sectionId=uuid
```

Both query parameters are required. The endpoint returns the courses allocated
to the section for the specified academic session, with enrollment counts.

```json
{
  "success": true,
  "info": {
    "session": {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "2024-2025",
      "status": "active"
    },
    "batch": {
      "id": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
      "name": "Batch A"
    },
    "section": {
      "id": "6ba7b811-9dad-11d1-80b4-00c04fd430c8",
      "name": "Section 1"
    },
    "totalCourses": 1
  },
  "courses": [
    {
      "courseId": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
      "name": "Data Structures",
      "code": "CS201",
      "facultyName": "Dr. Jane Smith",
      "totalEnrolled": 45,
      "counts": {
        "regular": 30,
        "extra": 10,
        "reappear": 5
      }
    }
  ]
}
```

---

## Get Enrollment Details

```http
GET /course-enrollments/:id
```

```json
{
  "success": true,
  "data": {
    "student": {
      "id": "cc9e6679-7425-40de-944b-e07fc1f90ae7",
      "name": "Alex Student",
      "regNumber": "2024-CS-001",
      "semester": 1
    },
    "course": {
      "id": "8c9e6679-7425-40de-944b-e07fc1f90ae7",
      "name": "Data Structures",
      "code": "CS201"
    },
    "academicSession": {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "2024-2025"
    },
    "section": {
      "id": "6ba7b811-9dad-11d1-80b4-00c04fd430c8",
      "name": "Section 1"
    },
    "attempt": 1,
    "enrollmentDate": "2026-12-02T10:00:00.000Z",
    "enrollmentType": "regular"
  }
}
```

---

## List Students in a Course Allocation

```http
GET /course-enrollments/:allocationId/students?page=1&limit=20
```

Optional filters: `search` and `enrollmentType` (`regular`, `extra`, or
`reappear`). Pagination defaults to `page=1`, `limit=20` (maximum `100`).
Results are ordered by student registration number. The `counts` in the
response are allocation-wide and are not affected by these filters.

```json
{
  "success": true,
  "allocation": {
    "allocationId": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    "allocationType": "REGULAR",
    "allocationStatus": "active",
    "course": {
      "id": "8c9e6679-7425-40de-944b-e07fc1f90ae7",
      "name": "Data Structures",
      "code": "CS201",
      "creditHours": 3
    },
    "faculty": {
      "id": "9c9e6679-7425-40de-944b-e07fc1f90ae7",
      "username": "firstname.lastname",
      "name": "Dr. Jane Smith"
    },
    "section": {
      "id": "6ba7b811-9dad-11d1-80b4-00c04fd430c8",
      "name": "Section 1",
      "batch": {
        "id": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
        "name": "Batch A"
      }
    },
    "semester": {
      "id": "aa9e6679-7425-40de-944b-e07fc1f90ae7",
      "number": 1
    },
    "academicSession": {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "2024-2025"
    }
  },
  "totalEnrolled": 45,
  "counts": {
    "regular": 30,
    "extra": 10,
    "reappear": 5
  },
  "data": [
    {
      "id": "bb9e6679-7425-40de-944b-e07fc1f90ae7",
      "student": {
        "id": "cc9e6679-7425-40de-944b-e07fc1f90ae7",
        "stdRegNumber": "2024-CS-001",
        "firstName": "Alex",
        "middleName": null,
        "lastName": "Student",
        "name": "Alex Student",
        "registrationNumber": "2024-CS-001"
      },
      "enrollmentType": "regular",
      "attemptNumber": 1,
      "status": "enrolled",
      "enrolledAt": "2026-12-02T10:00:00.000Z"
    }
  ],
  "pagination": {
    "total": 45,
    "page": 1,
    "limit": 20,
    "totalPages": 3
  }
}
```

---

## Create an Extra or Reappear Enrollment

```http
POST /course-enrollments
```

Admin token required. Use `enrollmentType: "EXTRA"` to enroll a student in a
course outside their normal section, or `"REAPPEAR"` to register a repeat
attempt. A reappear enrollment requires at least one previous enrollment for
that course.

**Request body**

```json
{
  "studentId": "dd9e6679-7425-40de-944b-e07fc1f90ae7",
  "allocationId": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "enrollmentType": "EXTRA"
}
```

| Field                     | Type   | Required | Values              |
| ------------------------- | ------ | -------- | ------------------- |
| `studentId`               | UUID   | yes      | —                   |
| `studentAcademicRecordId` | UUID   | no       | Optional consistency check |
| `allocationId`            | UUID   | yes      | —                   |
| `enrollmentType`          | string | yes      | `EXTRA`, `REAPPEAR` |

The academic record is resolved for the academic session associated with the
allocation. If `studentAcademicRecordId` is also provided, it must identify
that same record.

**Response**

```json
{
  "success": true,
  "data": {
    "id": "bb9e6679-7425-40de-944b-e07fc1f90ae7",
    "studentAcademicRecordId": "dd9e6679-7425-40de-944b-e07fc1f90ae7",
    "allocationId": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    "attemptNumber": 1,
    "status": "enrolled",
    "isExtra": true,
    "enrolledAt": "2026-12-02T10:00:00.000Z",
    "droppedAt": null,
    "droppedReason": null
  }
}
```

---

## Synchronize Enrollments

```http
POST /course-enrollments/sync
```

Admin token required. Bulk-creates enrollments for every student in the given
section and semester who is not already enrolled in each active allocation for
that session. Safe to call multiple times — existing enrollments are skipped.

**Request body**

```json
{
  "academicSessionId": "550e8400-e29b-41d4-a716-446655440000",
  "sectionId": "6ba7b811-9dad-11d1-80b4-00c04fd430c8",
  "semesterNumber": 1
}
```

| Field               | Type        | Required |
| ------------------- | ----------- | -------- |
| `academicSessionId` | UUID        | yes      |
| `sectionId`         | UUID        | yes      |
| `semesterNumber`    | integer ≥ 1 | yes      |

**Response**

```json
{
  "success": true,
  "data": {
    "totalExpected": 150,
    "created": 12,
    "alreadyExisting": 138,
    "failed": 0
  }
}
```

---

## Drop an Enrollment

```http
PATCH /course-enrollments/:id/drop
```

Admin token required. Sets the enrollment status to `dropped`. Cannot drop an
enrollment whose registration has been finalized, or one that is already
dropped.

**Request body**

```json
{
  "reason": "Student requested withdrawal"
}
```

| Field    | Type   | Required | Max length |
| -------- | ------ | -------- | ---------- |
| `reason` | string | yes      | 500 chars  |

**Response** — returns the full enrollment record after the drop.

```json
{
  "success": true,
  "data": {
    "id": "bb9e6679-7425-40de-944b-e07fc1f90ae7",
    "status": "dropped",
    "droppedAt": "2026-12-02T12:00:00.000Z",
    "droppedReason": "Student requested withdrawal",
    "studentAcademicRecord": {
      "student": {
        "id": "cc9e6679-7425-40de-944b-e07fc1f90ae7",
        "firstName": "Alex",
        "lastName": "Student"
      },
      "academicSession": {
        "id": "550e8400-e29b-41d4-a716-446655440000",
        "name": "2024-2025"
      },
      "section": {
        "id": "6ba7b811-9dad-11d1-80b4-00c04fd430c8",
        "name": "Section 1"
      }
    },
    "allocation": {
      "batchCourseAssignment": {
        "course": {
          "id": "8c9e6679-7425-40de-944b-e07fc1f90ae7",
          "name": "Data Structures",
          "code": "CS201"
        }
      }
    }
  }
}
```

---

## Lookups

### Batch List

Returns the batch ID and name for dropdowns. The `status` filter is optional;
allowed values are `ACTIVE`, `COMPLETED`, and `CANCELLED`.

```http
GET /academics/batches/list?status=ACTIVE
```

```json
[
  {
    "id": "uuid",
    "name": "Batch 2026"
  }
]
```

### List Sections for a Batch

Returns the sections belonging to the batch, ordered by name.

```http
GET /academics/batches/:batchId/sections
```

```json
[
  {
    "id": "uuid",
    "name": "A"
  }
]
```

### List Student Options

Returns a lightweight list for dropdowns.

```http
GET /students/options
```

**Response**:

```json
{
  "success": true,
  "data": [
    {
      "id": "uuid",
      "name": "Jane Smith",
      "regNumber": "2026001"
    }
  ]
}
```
