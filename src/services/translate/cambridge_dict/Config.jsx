import React from 'react';
import { NoConfigService } from '../../../components/ServiceConfigForm';

export function Config(props) {
    return <NoConfigService {...props} serviceName='cambridge_dict' />;
}
