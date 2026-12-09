/* Copyright(C) 2026, ManorCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * signIn.ts: Philo's sign-in record.
 */

import type { SignIn } from "../../types/index.ts";

// The sign-in record of Philo, which its tuning module names and the providers' registry lists. Philo signs in with a one-time code sent by email or text, so
// the record declares no automatic login: the person logs in once in the main Chrome, and the tuners take that login with the rest of the profile.
export const philoSignIn: SignIn = {

  domain: "philo.com",
  id: "philo",
  name: "Philo",
  startPage: "https://www.philo.com/player"
};
