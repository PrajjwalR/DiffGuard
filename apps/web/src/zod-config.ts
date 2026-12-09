import { z } from 'zod';

/**
 * Zod 4 probes whether `new Function` is allowed (to compile faster parsers).
 * Under the production Content Security Policy (no `unsafe-eval`, ADR-058)
 * that probe is blocked and reported as a violation. Validation is identical
 * without it, so it is turned off before any schema runs. Import this module
 * first in every entry point (the page and the worker).
 */
z.config({ jitless: true });
