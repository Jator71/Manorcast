/* Copyright(C) 2026, ManorCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * sites.ts: Philo's builtin site rows.
 */

import type { BuiltinDomainConfig } from "../../types/index.ts";
import { philoSignIn } from "./signIn.ts";

// The builtin site rows whose service is Philo, which the providers' registry composes into the builtin site table.
export const philoSites: Readonly<Record<string, BuiltinDomainConfig>> = {

  "philo.com": { iconUrl: "https://www.philo.com/favicon.ico", loginUrl: philoSignIn.startPage, profile: "philoGuide", service: "Philo", serviceTag: "philo" }
};
