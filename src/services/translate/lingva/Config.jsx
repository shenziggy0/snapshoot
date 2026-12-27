import React from 'react';
import { NoConfigService } from '../../../components/ServiceConfigForm';

export function Config(props) {
    return <NoConfigService {...props} serviceName='lingva' upstreamNotice={{ name: 'Lingva', host: 'lingva.pot-app.com' }} />;
}
