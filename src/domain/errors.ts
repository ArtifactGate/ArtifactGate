export class DomainError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = new.target.name;
  }
}
export class NotFound extends DomainError {
  constructor(what = 'resource') { super('not_found', `${what} not found`); }
}
export class Forbidden extends DomainError {
  constructor(message = 'not allowed') { super('forbidden', message); }
}
export class InvalidInput extends DomainError {
  constructor(message: string, public field?: string) { super('invalid_input', message); }
}
export class Conflict extends DomainError {
  constructor(message: string) { super('conflict', message); }
}
