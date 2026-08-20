import { env } from "../src/config/env.js";
import { TimeRepository } from "../src/db/repository.js";

const result = new TimeRepository().cleanupExpiredTimeData(env.TIME_DATA_RETENTION_DAYS);
console.log(JSON.stringify(result, null, 2));
