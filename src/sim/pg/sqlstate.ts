/** SQLSTATE codes (pgAdmin prints them, drivers choose their exception by them) for the messages the simulator produces. */
const SQLSTATES: [RegExp, string][] = [
  [/^relation ".*" does not exist/, '42P01'],
  [/^column .* does not exist/, '42703'],
  [/^syntax error/, '42601'],
  [/^duplicate key value/, '23505'],
  [/^could not create unique index/, '23505'],
  [/^permission denied/, '42501'],
  [/^must be owner/, '42501'],
  [/^canceling statement due to statement timeout/, '57014'],
  [/^canceling statement due to lock timeout/, '55P03'],
  [/^canceling statement due to user request/, '57014'],
  [/^could not obtain lock/, '55P03'],
  [/^current transaction is aborted/, '25P02'],
  [/^cannot execute .* in a read-only transaction/, '25006'],
  [/cannot run inside a transaction block/, '25001'],
  [/^role ".*" already exists/, '42710'],
  [/^role ".*" does not exist/, '42704'],
  [/^relation ".*" already exists/, '42P07'],
  [/^null value in column/, '23502'],
  [/^insert or update on table .* violates foreign key/, '23503'],
  [/^invalid input syntax/, '22P02'],
  [/^division by zero/, '22012'],
  [/^(type|role|operator class|access method) ".*" does not exist/, '42704'],
  [/^(operator|function) .*does not exist/s, '42883'],
  [/^permission denied/, '42501'],
  [/^extension ".*" is not available/, '0A000'],
  [/^extension ".*" already exists/, '42710'],
  [/^(different vector dimensions|expected \d+ dimensions|vector (must|cannot)|NaN not allowed|infinite value)/, '22000'],
  [/^malformed vector literal/, '22P02'],
  [/^value too long/, '22001'],
  [/^column reference ".*" is ambiguous/, '42702'],
  [/must appear in the GROUP BY|aggregate functions are not allowed/, '42803'],
  [/out of bounds for option|outside the valid range/, '22023'],
];

export function sqlState(message: string): string {
  return SQLSTATES.find(([re]) => re.test(message))?.[1] ?? 'XX000';
}
