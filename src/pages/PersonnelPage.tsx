import React from 'react';
import { PersonnelView } from '../components/PersonnelView';
import { LocationModel } from '../types';

interface PersonnelPageProps {
  locations: LocationModel[];
}

export const PersonnelPage: React.FC<PersonnelPageProps> = ({ locations }) => {
  return <PersonnelView locations={locations} />;
};
