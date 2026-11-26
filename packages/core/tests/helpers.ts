// Factories for integration tests; shared with the other packages through '@elisapart/core/testing'.
export {
  assignRole,
  createEmployeeRecord,
  createPasskey,
  createUnit,
  createUser,
  createUserWithPassword,
  dayFromToday,
  functionValue,
  functionValues,
  system,
} from '../src/testing/factories';
export { VirtualAuthenticator } from '../src/testing/virtual-authenticator';
