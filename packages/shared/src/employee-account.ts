const employeeNumberPattern = /(?:[0-9]{8}|wx[0-9]{7})/.source;

export const AIREQ_EMPLOYEE_NUMBER_PATTERN = new RegExp(`^${employeeNumberPattern}$`);
export const AIREQ_EMPLOYEE_ACCOUNT_PATTERN = new RegExp(
  `^(?:[a-z]${employeeNumberPattern}|[0-9]{9})$`,
);
