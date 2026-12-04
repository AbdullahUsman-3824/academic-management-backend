# Results APIs

> **Base URL**: `http://localhost:3000`
> **Auth**: All routes require `Authorization: Bearer <token>`. Bulk workbook
> download/import and batch finalization additionally require an admin token.

---

## Table of Contents

1. [List Eligible Batches](#list-eligible-batches)
2. [Preview Batch Results](#preview-batch-results)
3. [Finalize Batch Results](#finalize-batch-results)
4. [Get Batch Result History](#get-batch-result-history)
5. [Download Bulk Result Workbook](#download-bulk-result-workbook)
6. [Import Bulk Results](#import-bulk-results)

---

## List Eligible Batches

```http
GET /results/eligible-batches
```

Returns batches with non-dropped course enrollments in the active academic
session and each batch's current semester. A batch with all of its enrollments
already finalized is omitted. Batches with incomplete draft results are
included so the outstanding results can be completed.

```json
{
  "success": true,
  "data": {
    "academicSession": {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "Fall 2026"
    },
    "batches": [
      {
        "id": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
        "name": "SP23",
        "totalStudents": 400,
        "totalEnrollments": 3200,
        "enteredResults": 3150,
        "pendingResults": 50
      }
    ]
  }
}
```

`totalStudents` counts students with an academic record in the batch's current
semester and active session. Enrollment counts are based on their actual
non-dropped course enrollments, including extra and reappear enrollments.
`enteredResults` counts enrollments with a result value; pending is the
difference between total enrollments and entered results.

---

## Preview Batch Results

```http
GET /results/batches/:batchId/preview
```

Returns result records for the selected batch's current semester in the active
academic session. All sections are included. Only actual, non-dropped course
enrollments are returned; an enrollment without a result has `result: null`.
This endpoint does not create or update records. Batches whose enrollments are
all finalized cannot be previewed.

```json
{
  "success": true,
  "data": {
    "batch": {
      "id": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
      "name": "SP23"
    },
    "academicSession": {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "Fall 2026"
    },
    "summary": {
      "totalStudents": 400,
      "totalEnrollments": 3200,
      "enteredResults": 3150,
      "pendingResults": 50
    },
    "students": [
      {
        "studentId": "cc9e6679-7425-40de-944b-e07fc1f90ae7",
        "registrationNumber": "SP23-001",
        "name": "Ali Ahmed",
        "section": "A",
        "summary": {
          "passCount": 5,
          "failCount": 2,
          "pendingCount": 1
        },
        "courses": [
          {
            "courseEnrollmentId": "bb9e6679-7425-40de-944b-e07fc1f90ae7",
            "courseCode": "CS101",
            "courseName": "Programming",
            "result": "PASS"
          },
          {
            "courseEnrollmentId": "aa9e6679-7425-40de-944b-e07fc1f90ae7",
            "courseCode": "CS102",
            "courseName": "Database",
            "result": null
          }
        ]
      }
    ]
  }
}
```

---

## Finalize Batch Results

```http
POST /results/batch/:batchId/finalize
```

Admin token required. Finalizes all eligible course enrollments for the batch
in the active academic session as one transaction. Every non-dropped
enrollment must have a `PASS` or `FAIL` result. If any result is missing or
invalid, the operation fails without committing changes. A batch cannot be
finalized again for the same session.

Optionally submit result corrections in the same request. The `changes` field
can be omitted or set to an empty array. Enrollment IDs must be unique and
belong to the selected batch and session. Results accept only `PASS` or `FAIL`.

**Request body**

```json
{
  "changes": [
    {
      "courseEnrollmentId": "bb9e6679-7425-40de-944b-e07fc1f90ae7",
      "result": "PASS"
    },
    {
      "courseEnrollmentId": "aa9e6679-7425-40de-944b-e07fc1f90ae7",
      "result": "FAIL"
    }
  ]
}
```

| Field                          | Type  | Required | Values       |
| ------------------------------ | ----- | -------- | ------------ |
| `changes`                      | array | no       | —            |
| `changes[].courseEnrollmentId` | UUID  | yes      | Unique in request |
| `changes[].result`             | string | yes     | `PASS`, `FAIL` |

**Response**

```json
{
  "success": true,
  "message": "Batch results finalized successfully",
  "data": {
    "batchId": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    "academicSessionId": "550e8400-e29b-41d4-a716-446655440000",
    "totalStudents": 400,
    "totalResults": 3200,
    "passCount": 2800,
    "failCount": 400,
    "finalizedAt": "2026-12-04T10:00:00.000Z"
  }
}
```

Result records are marked `FINALIZED` with the current admin and timestamp.
Enrollments with passing results become `COMPLETED`; failed regular/extra
enrollments become `FAILED`. A failed reappear enrollment remains `REAPPEAR`;
finalization does not create retake enrollments.

---

## Get Batch Result History

```http
GET /results/batches/:batchId/history?academicSessionId=<uuid>
```

`academicSessionId` is required. Returns only finalized results for that exact
batch and session, using historical academic records and sections. Current
batch activity and student status do not determine historical inclusion.
Students without finalized enrollments are omitted. This endpoint is read-only.

```json
{
  "success": true,
  "data": {
    "batch": {
      "id": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
      "name": "SP23"
    },
    "academicSession": {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "Fall 2026"
    },
    "finalizedAt": "2026-12-04T10:00:00.000Z",
    "finalizedBy": {
      "id": "9c9e6679-7425-40de-944b-e07fc1f90ae7",
      "name": "admin"
    },
    "summary": {
      "totalStudents": 400,
      "totalEnrollments": 3200,
      "passCount": 2800,
      "failCount": 400
    },
    "students": [
      {
        "studentId": "cc9e6679-7425-40de-944b-e07fc1f90ae7",
        "registrationNumber": "SP23-001",
        "name": "Ali Ahmed",
        "section": "A",
        "summary": {
          "passCount": 5,
          "failCount": 2
        },
        "courses": [
          {
            "courseEnrollmentId": "bb9e6679-7425-40de-944b-e07fc1f90ae7",
            "courseCode": "CS101",
            "courseName": "Programming",
            "result": "PASS"
          }
        ]
      }
    ]
  }
}
```

If the batch or academic session does not exist, the API returns not found. If
there are no finalized results, the response contains an empty `students`
array, zero counts, and `null` values for `finalizedAt` and `finalizedBy`.

---

## Download Bulk Result Workbook

```http
GET /results/bulk-entry
```

Admin token required. Downloads `MLC_Bulk_Results.xlsx`, containing one sheet
per eligible batch with current-session enrollment details and existing
results. The `courseEnrollmentId` column identifies the enrollment to update.
Finalized result cells are locked in the workbook.

---

## Import Bulk Results

```http
POST /results/bulk-entry
Content-Type: multipart/form-data
```

Admin token required. Send an `.xlsx` file in the `file` field (maximum 5 MB).
The workbook must contain a `courseEnrollmentId` column and a `result` column.
Non-empty results must be `PASS` or `FAIL`. Blank result cells are skipped.
Draft results are created or updated; finalized results cannot be overwritten.

The response summarizes processed rows and row-specific validation errors:

```json
{
  "success": true,
  "message": "Bulk results imported",
  "data": {
    "totalRows": 2,
    "resultsSubmitted": 2,
    "created": 1,
    "updated": 0,
    "skippedBlank": 0,
    "skippedFinalized": 0,
    "rejected": 1,
    "errors": [
      {
        "sheet": "SP23",
        "row": 3,
        "courseEnrollmentId": "aa9e6679-7425-40de-944b-e07fc1f90ae7",
        "errors": ["Result must be PASS or FAIL"]
      }
    ]
  }
}
```
