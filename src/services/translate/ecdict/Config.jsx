import React from 'react';
import { NoConfigService } from '../../../components/ServiceConfigForm';

export function Config(props) {
    return <NoConfigService {...props} serviceName='ecdict' upstreamNotice={{ name: 'ECDICT', host: 'pot-app.com/api/dict' }} />;
}
