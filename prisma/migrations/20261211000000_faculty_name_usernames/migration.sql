DO $$
DECLARE
  faculty_row RECORD;
  base_username TEXT;
  candidate TEXT;
  suffix INTEGER;
BEGIN
  FOR faculty_row IN
    SELECT f.user_id, f.first_name, f.last_name
    FROM faculties f
    ORDER BY f.created_at, f.id
  LOOP
    base_username := trim(both '.' from regexp_replace(
      regexp_replace(lower(concat_ws('.', faculty_row.first_name, faculty_row.last_name)), '[^a-z0-9]+', '.', 'g'),
      '\.+', '.', 'g'
    ));
    IF base_username = '' THEN
      base_username := 'faculty';
    END IF;
    candidate := base_username;
    suffix := 2;
    WHILE EXISTS (
      SELECT 1 FROM users u
      WHERE u.username = candidate AND u.id <> faculty_row.user_id
    ) LOOP
      candidate := base_username || '.' || suffix::TEXT;
      suffix := suffix + 1;
    END LOOP;
    UPDATE users SET username = candidate WHERE id = faculty_row.user_id;
  END LOOP;
END $$;

UPDATE users u
SET username = lower(s.std_reg_number)
FROM students s
WHERE s.user_id = u.id;

UPDATE students SET std_reg_number = lower(std_reg_number);

ALTER TABLE faculties DROP COLUMN employee_number;

DELETE FROM system_settings
WHERE key IN ('faculty.autoGenerateEmployeeNumber', 'faculty.employeeNumberPrefix');
