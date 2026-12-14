'use client';

import type { ReactNode } from 'react';
import { AuthContext, localOnlyAuth } from './AuthContextBase';

export { useAuth } from './AuthContextBase';

// Worker key verification is independent of Readest accounts.
export const AuthProvider = ({ children }: { children: ReactNode }) => (
  <AuthContext.Provider value={localOnlyAuth}>{children}</AuthContext.Provider>
);
