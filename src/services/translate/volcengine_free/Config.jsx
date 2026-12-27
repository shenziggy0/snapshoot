import React from 'react';
import { NoConfigService } from '../../../components/ServiceConfigForm';

export function Config(props) {
    return <NoConfigService {...props} serviceName='volcengine_free' messageKey='services.translate.volcengine_free.hint' />;
}
