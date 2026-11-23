'use client';
// The departments one hotel has switched on, for the forms that assign a person to a hotel.
import type { DepartmentList } from '@elisapart/core';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

export interface UnitDepartmentOption {
  /** The department as it exists in the hotel (unit department id). */
  id: string;
  name: string;
}

/** `null` while loading (or with no hotel chosen), then the hotel's departments. */
export function useUnitDepartments(unitId: string): UnitDepartmentOption[] | null {
  const [loaded, setLoaded] = useState<{ unitId: string; items: UnitDepartmentOption[] } | null>(null);
  useEffect(() => {
    if (!unitId) return;
    let current = true;
    const done = (items: UnitDepartmentOption[]) => {
      if (current) setLoaded({ unitId, items });
    };
    api<DepartmentList>(`/admin/departments?unitId=${unitId}`)
      .then((result) =>
        done(result.items.filter((d) => d.inUnit?.active).map((d) => ({ id: d.inUnit?.unitDepartmentId ?? '', name: d.name }))),
      )
      .catch(() => done([]));
    return () => {
      current = false;
    };
  }, [unitId]);
  return loaded?.unitId === unitId ? loaded.items : null;
}
